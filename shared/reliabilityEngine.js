const AVAILABILITY_DISCLAIMER =
  "Schedule/reliability estimate only — live berth & seat availability not confirmed.";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function createRng(seed) {
  if (seed === undefined || seed === null) return Math.random;
  let h = 2166136261 >>> 0;
  const str = String(seed);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function extractStationDelaySeries(delayData, stationCode) {
  if (!delayData) return [];
  if (Array.isArray(delayData)) {
    return delayData.map(Number).filter(Number.isFinite);
  }
  if (Array.isArray(delayData.history) && delayData.history.length > 0) {
    const filtered = stationCode
      ? delayData.history.filter(
          (item) =>
            !item?.station_code ||
            item.station_code === stationCode ||
            item.code === stationCode
        )
      : delayData.history;
    const source = filtered.length > 0 ? filtered : delayData.history;
    return source
      .map(
        (item) =>
          item?.station_delay ??
          item?.delay ??
          item?.delay_min ??
          item?.avg_delay
      )
      .map(Number)
      .filter(Number.isFinite);
  }
  if (Array.isArray(delayData.stationSummary) && delayData.stationSummary.length > 0) {
    const match = stationCode
      ? delayData.stationSummary.find(
          (s) => s?.station_code === stationCode || s?.code === stationCode
        )
      : null;
    const candidate = match || delayData.stationSummary[0];
    const val =
      candidate?.avg_delay ?? candidate?.average_delay ?? candidate?.delay_min;
    return Number.isFinite(Number(val)) ? [Number(val)] : [];
  }
  return [];
}

function detectDisruptionStatus(leg = {}, liveStatus = null) {
  const statusText = String(
    liveStatus?.runningStatus || leg?.status || leg?.runningStatus || ""
  ).toLowerCase();
  const isCancelled = statusText.includes("cancel");
  const isShortTerminated =
    statusText.includes("short term") ||
    statusText.includes("terminated") ||
    statusText.includes("diverted");
  return { isCancelled, isShortTerminated };
}

function analyzeDelayHistory(history = [], lateThresholdMins = 15, currentDelay = 0) {
  const samples = history.map(Number).filter(Number.isFinite);
  const n = samples.length;
  const lateCount = samples.filter((d) => d >= lateThresholdMins).length;
  const lateFrequency = n ? lateCount / n : 0;

  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = percentile(sorted, 0.5);
  const p80 = percentile(sorted, 0.8);
  const p90 = percentile(sorted, 0.9);
  const iqr = Math.max(5, p80 - percentile(sorted, 0.2));

  const numericCurrent = Number.isFinite(Number(currentDelay)) ? Number(currentDelay) : 0;
  const isUnusual =
    n >= 3 ? numericCurrent > p80 + 0.5 * iqr : numericCurrent >= lateThresholdMins * 2;
  const historyClassification = isUnusual
    ? "Unusual spike"
    : lateFrequency >= 0.4
      ? "Frequently late"
      : "Mostly on-time";

  const series = n ? [...samples.slice(-5), numericCurrent] : [numericCurrent];
  const prev = series.length >= 2 ? series[series.length - 2] : numericCurrent;
  const delta = numericCurrent - prev;
  const trend =
    delta <= -5 ? "Recovering" : delta >= 5 ? "Falling behind" : "Holding steady";

  return {
    sampleCount: n,
    lateFrequency,
    p50,
    p80,
    p90,
    isUnusual,
    historyClassification,
    trend,
    trendDeltaMins: delta,
    chartSeries: series
  };
}

function sampleTransferMinutes(profile = {}, rng = Math.random) {
  const min = Number(profile.minMins ?? 6);
  const mode = Number(profile.modeMins ?? 12);
  const max = Math.max(mode + 1, Number(profile.maxMins ?? 22));
  const u = rng();
  const c = (mode - min) / Math.max(1, max - min);
  if (u < c) return min + Math.sqrt(u * (max - min) * (mode - min));
  return max - Math.sqrt((1 - u) * (max - min) * (max - mode));
}

function evaluateJourneyReliability(journey = {}, options = {}) {
  const samples = options.samples || 800;
  const safetyMarginMins = options.safetyMarginMins ?? 2;
  const rng = createRng(options.seed);
  const legs = Array.isArray(journey.legs) ? journey.legs : [];
  const connections = Array.isArray(journey.connections) ? journey.connections : [];

  const legAnalyses = legs.map((leg) => {
    const rawSeries = Array.isArray(leg.delayHistory)
      ? leg.delayHistory
      : extractStationDelaySeries(leg.delayHistory, leg.to);
    return analyzeDelayHistory(rawSeries, 15, Number(leg.currentDelayMins || 0));
  });

  const disruptionNotes = [];
  legs.forEach((leg, idx) => {
    const d = detectDisruptionStatus(leg, leg.liveStatus);
    if (d.isCancelled) {
      disruptionNotes.push(`Leg ${idx + 1} (${leg.trainNumber || "train"}) shows cancelled status.`);
    } else if (d.isShortTerminated) {
      disruptionNotes.push(
        `Leg ${idx + 1} (${leg.trainNumber || "train"}) shows short-termination/diversion risk before destination.`
      );
    }
  });

  const legSuccessCounts = new Array(connections.length).fill(0);
  let wholeTripSuccess = 0;
  const reasons = [...disruptionNotes];

  for (let i = 0; i < samples; i++) {
    let ok = true;
    let slip = 0;

    for (let c = 0; c < connections.length; c++) {
      const conn = connections[c];
      const leg = legs[c] || {};
      const disruption = detectDisruptionStatus(leg, leg.liveStatus);
      if (disruption.isCancelled) {
        ok = false;
        continue;
      }

      const histSeries = legAnalyses[c]?.chartSeries || [];
      const liveDelay = Number(leg.currentDelayMins || 0);
      const histSample = histSeries.length
        ? histSeries[Math.floor(rng() * histSeries.length)]
        : liveDelay;
      const stalenessSpread = clamp(Number(journey.dataAgeMins || 0) / 25, 0, 1.2) * 5;

      const hasLive =
        Number.isFinite(Number(leg.currentDelayMins)) && leg.currentDelayMins !== null;
      const blendedDelay = hasLive ? 0.65 * liveDelay + 0.35 * histSample : histSample;
      const arrDelay = Math.max(
        0,
        blendedDelay + (rng() - 0.4) * stalenessSpread + slip
      );

      const xferNeeded = sampleTransferMinutes(conn.transferProfile, rng);
      const buffer = Number(conn.scheduledBufferMins ?? 25);

      const made = buffer - arrDelay - xferNeeded >= safetyMarginMins;
      if (made) {
        legSuccessCounts[c]++;
      } else {
        ok = false;
      }
      slip = Math.max(0, arrDelay - buffer) * 0.15;
    }

    if (ok) wholeTripSuccess++;
  }

  const connectionProbabilities = connections.map((conn, idx) => {
    const buf = Number(conn.scheduledBufferMins ?? 25);
    const p90Walk = Number(conn.transferProfile?.maxMins ?? 22);
    const p80Delay = legAnalyses[idx]?.p80 ?? 0;
    if (buf < p90Walk + p80Delay) {
      reasons.push(
        `${conn.station || "Transfer"} has ${buf}m buffer vs ~${Math.round(p80Delay)}m p80 station delay + ${p90Walk}m worst transfer.`
      );
    }
    return {
      connectionId: conn.id || `conn-${idx + 1}`,
      station: conn.station || "Transfer Station",
      successProb: connections.length ? legSuccessCounts[idx] / samples : 1,
      stats: legAnalyses[idx] || analyzeDelayHistory([])
    };
  });

  if (Number(journey.dataAgeMins || 0) >= 15) {
    reasons.push(`Telemetry is ${journey.dataAgeMins}m stale; uncertainty band widened.`);
  }

  return {
    journeySuccessProb: connections.length ? wholeTripSuccess / samples : 1,
    connectionProbabilities,
    legAnalyses,
    reasons,
    availabilityDisclaimer: AVAILABILITY_DISCLAIMER
  };
}

module.exports = {
  AVAILABILITY_DISCLAIMER,
  analyzeDelayHistory,
  evaluateJourneyReliability,
  extractStationDelaySeries,
  detectDisruptionStatus
};