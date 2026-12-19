import {
  evaluateJourneyReliability,
  analyzeDelayHistory,
  AVAILABILITY_DISCLAIMER
} from "./reliabilityEngine.js";

function toMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== "string") return Number.MAX_SAFE_INTEGER;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  return Number(match[1]) * 60 + Number(match[2]);
}

function estimateSingleLegReliability(route = {}) {
  if (Array.isArray(route.connections) && route.connections.length > 0) {
    return evaluateJourneyReliability(route, { samples: 400 }).journeySuccessProb;
  }
  const leg = route.legs?.[0] || {};
  const hist = Array.isArray(leg.delayHistory) ? leg.delayHistory : [];
  const currentDelay = Number(leg.currentDelayMins ?? 0);
  const stats = analyzeDelayHistory(hist, 15, currentDelay);

  const baseFromHistory = hist.length ? 1 - stats.lateFrequency * 0.65 : 0.78;
  const delayPenalty =
    currentDelay >= 45 ? 0.28 : currentDelay >= 25 ? 0.18 : currentDelay >= 10 ? 0.08 : 0;
  const spikePenalty = stats.isUnusual ? 0.1 : 0;

  return Math.max(0.15, Math.min(0.96, Number((baseFromHistory - delayPenalty - spikePenalty).toFixed(2))));
}

export { AVAILABILITY_DISCLAIMER };

export function planAlternativeConnections(
  originalJourney = {},
  candidateRoutes = [],
  minSuccessProb = 0.75,
  options = {}
) {
  const origEval = evaluateJourneyReliability(originalJourney, options);
  const origDuration = Number(originalJourney.totalDurationMins);
  const hasOrigDuration = Number.isFinite(origDuration) && origDuration > 0;

  const ranked = (Array.isArray(candidateRoutes) ? candidateRoutes : [])
    .map((route) => {
      const transfers = Math.max(0, (route.legs?.length || 1) - 1);
      const routeDuration = Number(route.totalDurationMins);
      const hasRouteDuration = Number.isFinite(routeDuration) && routeDuration > 0;

      const extraJourneyMins =
        typeof route.extraJourneyMins === "number"
          ? route.extraJourneyMins
          : hasOrigDuration && hasRouteDuration
            ? routeDuration - origDuration
            : null;

      const changesStations = (route.connections || []).some((c) => Boolean(c.crossStation));
      const reliabilityProb =
        typeof route.reliabilityProb === "number"
          ? route.reliabilityProb
          : estimateSingleLegReliability(route);

      return {
        ...route,
        transfers,
        changesStations,
        extraJourneyMins,
        reliabilityProb,
        meetsThreshold: reliabilityProb >= minSuccessProb,
        riskReasons: route.riskReasons || [],
        availabilityDisclaimer: AVAILABILITY_DISCLAIMER
      };
    })
    .sort((a, b) => {
      if (b.reliabilityProb !== a.reliabilityProb) return b.reliabilityProb - a.reliabilityProb;
      if (a.transfers !== b.transfers) return a.transfers - b.transfers;
      return toMinutes(a.arrivalTime) - toMinutes(b.arrivalTime);
    });

  const recommendedReplacement =
    origEval.journeySuccessProb < minSuccessProb
      ? ranked.find((r) => r.meetsThreshold) || ranked[0] || null
      : null;

  return {
    originalReliabilityProb: origEval.journeySuccessProb,
    recommendedReplacement,
    alternatives: ranked,
    availabilityDisclaimer: AVAILABILITY_DISCLAIMER
  };
}