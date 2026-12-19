function getDateTime(journeyDate, day, time) {
  if (!journeyDate || !time) return null;

  const [hours, minutes] = time.split(":").map(Number);

  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 || hours > 23 ||
    minutes < 0 || minutes > 59
  ) {
    return null;
  }

  const [year, month, date] = journeyDate.split("-").map(Number);

  const journeyDay = new Date(
    Date.UTC(year, month - 1, date + (Number(day || 1) - 1))
  );

  const actualDate = journeyDay.toISOString().slice(0, 10);

  // Explicitly interpret railway schedule times as IST.
  return new Date(
    `${actualDate}T${time}:00+05:30`
  ).toISOString();
}

function extractStationDelayFromLive(data, targetStationCode, targetStationIndex = null) {
  if (!data || !targetStationCode) return null;

  const code = String(targetStationCode).trim().toUpperCase();
  const schedule = Array.isArray(data.days_schedule) ? data.days_schedule : [];

  // Prefer the delay recorded at the passenger's selected destination stop.
  const matches = schedule.filter((entry) => {
    const entryCode = String(
      entry?.station_code ||
      entry?.stn_code ||
      entry?.code ||
      entry?.stnCode ||
      entry?.station ||
      ""
    ).trim().toUpperCase();

    return entryCode === code;
  });

  if (!matches.length) return null;

  // Prefer the exact stop index selected in the schedule UI. If the
  // upstream live response has a different shape/order, fall back to the
  // last matching occurrence rather than silently choosing the first.
  const hasTargetIndex =
    targetStationIndex !== null &&
    targetStationIndex !== undefined &&
    targetStationIndex !== "" &&
    Number.isInteger(Number(targetStationIndex)) &&
    Number(targetStationIndex) >= 0;

  const indexedMatch = hasTargetIndex
    ? schedule[Number(targetStationIndex)]
    : null;
  const indexedCode = String(
    indexedMatch?.station_code ||
    indexedMatch?.stn_code ||
    indexedMatch?.code ||
    indexedMatch?.stnCode ||
    indexedMatch?.station ||
    ""
  ).trim().toUpperCase();
  const match = indexedCode === code ? indexedMatch : matches[matches.length - 1];
  const candidates = [
    match.arr_delay,
    match.arrival_delay,
    match.arrival_delay_min,
    match.arrDelay,
    match.arrivalDelay,
    match.delay_min,
    match.delay
  ];

  for (const value of candidates) {
    if (value === null || value === undefined || value === "") continue;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }

  return null;
}

function getTodayYMD() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function isPastRequestedDate(requestedDate) {
  const d = String(requestedDate || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d < getTodayYMD();
}

function normalizeSchedule(data, journeyDate) {
  return {
    trainNumber: data.train_number,
    trainName: data.train_name,
    source: data.from_stn,
    destination: data.to_stn,
    journeyDate,
    runningDays: data.running_days,

    stations: (data.stations || []).map((station) => ({
      code: station.code,
      name: station.name,

      arrivalTime: station.arr_time || null,
      departureTime: station.dep_time || null,

      arrivalDateTime: getDateTime(
        journeyDate,
        station.day,
        station.arr_time
      ),

      departureDateTime: getDateTime(
        journeyDate,
        station.day,
        station.dep_time
      ),

      day: station.day,
      haltMinutes: station.halt_min,
      distanceKm: station.distance_km,
      platform: station.platform || null,
      latitude: station.lat ?? null,
      longitude: station.lng ?? null
    }))
  };
}

function normalizeLiveStatus(
  data,
  requestedDate = null,
  targetStationCode = null,
  targetStationIndex = null
) {
  const stationDelay = extractStationDelayFromLive(
    data,
    targetStationCode,
    targetStationIndex
  );
  const topLevelDelay = data?.delay ?? null;
  const rawRunningStatus = data?.running_status || null;
  const startDate = data?.start_date ? String(data.start_date).slice(0, 10) : null;
  const lastUpdateDate = data?.lastUpdateIsoDate
    ? String(data.lastUpdateIsoDate).slice(0, 10)
    : null;

  const requestedPast = isPastRequestedDate(requestedDate);
  const startMismatch = Boolean(requestedPast && startDate && startDate !== requestedDate);
  const updatedAfterJourney = Boolean(
    requestedPast && lastUpdateDate && lastUpdateDate > requestedDate
  );
  const isLiveMismatch = Boolean(requestedPast && (startMismatch || updatedAfterJourney));

  const numericTopLevelDelay =
    topLevelDelay === null || topLevelDelay === undefined || topLevelDelay === ""
      ? null
      : Number(topLevelDelay);

  // For a completed journey, never substitute the train-wide/current delay
  // when a destination-specific delay is unavailable.
  let resolvedDelay = requestedPast && targetStationCode
    ? stationDelay
    : stationDelay !== null
      ? stationDelay
      : Number.isFinite(numericTopLevelDelay)
        ? numericTopLevelDelay
        : null;

  let delaySource = stationDelay !== null
    ? "station_schedule"
    : requestedPast && targetStationCode
      ? "destination_delay_unavailable"
      : "live_top_level";

  let runningStatus = rawRunningStatus;

  if (isLiveMismatch) {
    // Upstream returned a newer/active run for a past date; do not leak live delay into replay.
    resolvedDelay = null;
    delaySource = "mismatch_suppressed";
    runningStatus = "Ended";
  } else if (requestedPast) {
    // The passenger's dated journey is over even if the same train service
    // continues or starts another run after the selected destination.
    runningStatus = "Ended";
  }

  return {
    trainNumber: data.train_number || null,
    trainName: data.train_name || null,

    journeyStartDate: data.start_date || null,
    currentStation: data.curStn || null,

    delayMinutes: resolvedDelay,
    delaySource,
    isLiveMismatch,
    runningStatus,

    lastUpdated: data.lastUpdated || null,
    lastUpdatedISO: data.lastUpdateIsoDate || null,

    fallbackSource: data.fallback_source || null,

    // Preserve station-level information for further processing.
    stations: data.days_schedule || [],

    // Keep original response available for debugging.
    raw: data
  };
}

function normalizeDelayHistory(data) {
  const history = Array.isArray(data?.delays)
    ? data.delays
    : Array.isArray(data?.data)
      ? data.data
      : [];

  return {
    trainInfo: data?.train_info || null,
    stationCode: data?.station_code || null,
    stationName: data?.station_name || null,
    summary: data?.summary || null,
    stationSummary: data?.station_summary || [],
    history,
    status: data?.status || null
  };
}

module.exports = {
  normalizeSchedule,
  normalizeLiveStatus,
  normalizeDelayHistory
};