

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

function normalizeLiveStatus(data) {
  return {
    trainNumber: data.train_number || null,
    trainName: data.train_name || null,

    journeyStartDate: data.start_date || null,
    currentStation: data.curStn || null,

    delayMinutes: data.delay ?? null,
    runningStatus: data.running_status || null,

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
  return {
    trainInfo: data.train_info || null,
    stationSummary: data.station_summary || [],
    history: data.data || [],
    status: data.status || null
  };
}

module.exports = {
  normalizeSchedule,
  normalizeLiveStatus,
  normalizeDelayHistory
};
