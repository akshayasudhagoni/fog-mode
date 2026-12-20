import { useState, useEffect, useMemo } from "react";
import "./index.css";
import { LANGUAGE_OPTIONS, TRANSLATIONS } from "./i18n";
import ReliabilityInsights from "./components/ReliabilityInsights.jsx";
import {
  analyzeDelayHistory,
  evaluateJourneyReliability,
  extractStationDelaySeries,
  AVAILABILITY_DISCLAIMER
} from "./utils/reliabilityEngine.js";

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || "http://localhost:5000").replace(/\/+$/, "");

const PACE_OFFSETS = { brisk: -3, normal: 0, slow: 8 };
const LUGGAGE_OFFSETS = { light: 0, moderate: 5, heavy: 10 };
const MOBILITY_OFFSETS = { none: 0, extra_time: 10, assistance: 18 };
const CROWD_OFFSETS = { normal: 0, peak: 8, festival: 15 };

const FESTIVAL_CALENDAR_2026 = [
  { name: "New Year Travel Rush", start: "2026-01-01", end: "2026-01-02", region: "Pan-India", rushBufferDays: 1 },
  { name: "Pongal / Makar Sankranti / Bihu", start: "2026-01-14", end: "2026-01-16", region: "South, East & Northeast India", rushBufferDays: 1 },
  { name: "Republic Day Weekend", start: "2026-01-26", end: "2026-01-26", region: "Pan-India", rushBufferDays: 1 },
  { name: "Holi", start: "2026-03-04", end: "2026-03-04", region: "North, East & West India", rushBufferDays: 1 },
  { name: "Ugadi / Gudi Padwa", start: "2026-03-19", end: "2026-03-19", region: "South & West India", rushBufferDays: 1 },
  { name: "Eid-ul-Fitr", start: "2026-03-20", end: "2026-03-21", region: "Pan-India", rushBufferDays: 1 },
  { name: "Rongali Bihu", start: "2026-04-14", end: "2026-04-16", region: "Assam & Northeast India", rushBufferDays: 1 },
  { name: "Independence Day", start: "2026-08-15", end: "2026-08-15", region: "Pan-India", rushBufferDays: 1 },
  { name: "Onam", start: "2026-08-26", end: "2026-08-28", region: "Kerala & South India", rushBufferDays: 1 },
  { name: "Ganesh Chaturthi", start: "2026-09-14", end: "2026-09-15", region: "Maharashtra & South India", rushBufferDays: 1 },
  { name: "Durga Puja / Dussehra", start: "2026-10-18", end: "2026-10-21", region: "East, Northeast & Pan-India", rushBufferDays: 1 },
  { name: "Diwali", start: "2026-11-08", end: "2026-11-09", region: "Pan-India", rushBufferDays: 2 },
  { name: "Chhath Puja", start: "2026-11-15", end: "2026-11-16", region: "Bihar, Jharkhand, UP & Delhi", rushBufferDays: 1 },
  { name: "Christmas / Year-End Rush", start: "2026-12-24", end: "2026-12-31", region: "Pan-India", rushBufferDays: 1 }
];

const SAFETY_BUFFER_MINUTES = 5;

function DelaySparkline({ values = [] }) {
  if (!Array.isArray(values) || values.length < 2) return null;
  const max = Math.max(...values.map((v) => Math.max(0, Number(v) || 0)), 10);
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 116 + 2;
      const y = 32 - (Math.max(0, Number(v) || 0) / max) * 26;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width="120" height="36" viewBox="0 0 120 36" aria-label="Station delay history sparkline">
      <polyline fill="none" stroke="currentColor" strokeWidth="2" points={points} />
    </svg>
  );
}

function toPassengerTrend(stats, t) {
  if (!stats) return null;
  const freqPct = Math.round((stats.lateFrequency || 0) * 100);
  const patternLabel =
    stats.historyClassification === "Unusual spike"
      ? t.unusualDelay || "Much later than usual today"
      : stats.historyClassification === "Frequently late"
        ? t.oftenLate || "Often runs late"
        : t.usuallyOnTime || "Usually on time";

  const delta = Math.abs(stats.trendDeltaMins || 0);
  const trendLabel =
    stats.trend === "Recovering"
      ? t.makingUpTime || `Catching up on time (${delta}m)`
      : stats.trend === "Falling behind"
        ? t.losingTime || `Getting later (+${delta}m)`
        : t.steadyPace || "Delay staying about the same";

  return { freqPct, patternLabel, trendLabel };
}

function parseISODateOnly(dateStr) {
  if (!dateStr) return null;
  const part = String(dateStr).slice(0, 10);
  const [y, m, d] = part.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(Date.UTC(y, m - 1, d));
}

function getTodayDateString() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getDateRelation(dateStr) {
  if (!dateStr) return "unknown";
  const today = parseISODateOnly(getTodayDateString())?.getTime();
  const target = parseISODateOnly(dateStr)?.getTime();
  if (!today || !target) return "unknown";
  const diffDays = Math.round((target - today) / 86400000);
  if (diffDays < 0) return "past";
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "tomorrow";
  return "future";
}

function extractHistoricalAverageDelay(delayData, stationCode) {
  if (!delayData) return null;
  if (Array.isArray(delayData.stationSummary) && delayData.stationSummary.length > 0) {
    const match = stationCode
      ? delayData.stationSummary.find((s) => s?.station_code === stationCode || s?.code === stationCode)
      : null;
    const candidate = match || delayData.stationSummary[0];
    const val = candidate?.avg_delay ?? candidate?.average_delay ?? candidate?.delay_min ?? null;
    if (typeof val === "number" && Number.isFinite(val)) return Math.max(0, Math.round(val));
  }
  const series = extractStationDelaySeries(delayData, stationCode);
  if (series.length > 0) {
    return Math.max(0, Math.round(series.reduce((a, b) => a + b, 0) / series.length));
  }
  return null;
}

function extractHistoricalDelayForDate(delayData, targetDate, stationCode) {
  const list = Array.isArray(delayData?.history)
    ? delayData.history
    : Array.isArray(delayData?.delays)
      ? delayData.delays
      : [];

  const targetYMD = String(targetDate || "").slice(0, 10);
  const code = String(stationCode || "").trim().toUpperCase();

  const pickDelay = (entry) => {
    const raw =
      entry?.delay_min ??
      entry?.delay ??
      entry?.avg_delay ??
      entry?.arr_delay ??
      entry?.arrival_delay;
    const num = Number(raw);
    return Number.isFinite(num) ? Math.max(0, Math.round(num)) : null;
  };

  if (targetYMD) {
    for (const entry of list) {
      const entryCode = String(entry?.station_code || entry?.code || code || "")
        .trim()
        .toUpperCase();
      if (code && entryCode && entryCode !== code) continue;

      const entryDate = String(
        entry?.date || entry?.journey_date || entry?.doj || entry?.run_date || ""
      ).slice(0, 10);
      if (entryDate === targetYMD) {
        const val = pickDelay(entry);
        if (val !== null) return val;
      }
    }
  }

  return extractHistoricalAverageDelay(delayData, stationCode);
}

function detectCrowdFromDate(dateOrDateTime, holidaysList = []) {
  const target = parseISODateOnly(dateOrDateTime);
  if (!target) {
    return {
      level: "normal",
      offset: 0,
      label: "Normal (no date set)",
      detail: "Set a journey date to auto-detect weekends and festival rush windows."
    };
  }
  const targetMs = target.getTime();
  const dayMs = 86400000;

  for (const h of holidaysList) {
    const hDate = parseISODateOnly(h.holidayDate)?.getTime();
    if (!hDate) continue;
    const buffer = Number(h.rushDays || 1);
    if (targetMs >= hDate - buffer * dayMs && targetMs <= hDate + buffer * dayMs) {
      return {
        level: "festival",
        offset: 15,
        label: `Festival rush (${h.name})`,
        detail: `${h.name} rush window (${h.region || "India"}) · Source: DynamoDB`
      };
    }
  }

  for (const fest of FESTIVAL_CALENDAR_2026) {
    const start = parseISODateOnly(fest.start).getTime();
    const end = parseISODateOnly(fest.end).getTime();
    if (
      targetMs >= start - (fest.rushBufferDays || 1) * dayMs &&
      targetMs <= end + (fest.rushBufferDays || 1) * dayMs
    ) {
      return {
        level: "festival",
        offset: 15,
        label: `Festival rush (${fest.name})`,
        detail: `${fest.name} rush window (${fest.region})`
      };
    }
  }

  const day = target.getUTCDay();
  if (day === 0 || day === 5 || day === 6) {
    const dayName = ["Sunday", "", "", "", "", "Friday", "Saturday"][day];
    return {
      level: "peak",
      offset: 8,
      label: `Weekend rush (${dayName})`,
      detail: `Typical ${dayName} passenger volume`
    };
  }

  return {
    level: "normal",
    offset: 0,
    label: "Normal weekday",
    detail: "No major festival or weekend rush detected"
  };
}

function makeEmptyLeg(id) {
  return {
    id,
    journeyDate: "",
    train: "",
    trainNumber: "",
    trainName: "",
    schedule: null,
    from: "",
    to: "",
    arrival: "",
    departure: "",
    arrivalDateTime: null,
    departureDateTime: null,
    transfer: "auto",
    transferTime: "",
    scheduleLoading: false,
    scheduleError: "",
    liveStatus: null,
    liveStatusLoading: false,
    liveStatusError: "",
    delayHistory: null,
    delayHistoryLoading: false
  };
}

const HIGH_TRAFFIC_STATIONS = new Set([
  "SC", "HYB", "KCG", "CHZ",
  "NDLS", "DLI", "NZM", "ANVT",
  "CSMT", "BCT", "MMCT", "LTT", "BDTS", "DR",
  "SBC", "YPR", "SMVB", "KJM",
  "MAS", "MS", "TBM",
  "HWH", "SDAH", "KOAA", "SHM",
  "VSKP", "DVD", "SCM",
  "BZA",
  "PUNE", "ADI", "JP", "LKO", "PNBE", "CNB"
]);

function getHaversineKm(lat1, lon1, lat2, lon2) {
  const nLat1 = Number(lat1), nLon1 = Number(lon1);
  const nLat2 = Number(lat2), nLon2 = Number(lon2);
  if (![nLat1, nLon1, nLat2, nLon2].every((v) => Number.isFinite(v) && v !== 0)) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(nLat2 - nLat1);
  const dLon = toRad(nLon2 - nLon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(nLat1)) * Math.cos(toRad(nLat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getTrafficProfile(arrivalTimeStr, fromCode, toCode) {
  const isHighTrafficCity =
    HIGH_TRAFFIC_STATIONS.has(fromCode) || HIGH_TRAFFIC_STATIONS.has(toCode);
  const hour = arrivalTimeStr ? parseInt(arrivalTimeStr.split(":")[0], 10) : null;

  if (hour === null || Number.isNaN(hour)) {
    return {
      minPerKm: isHighTrafficCity ? 4.0 : 3.0,
      label: isHighTrafficCity ? "High-traffic city average" : "Standard city average"
    };
  }

  const isPeak = (hour >= 8 && hour < 11) || (hour >= 17 && hour < 21);
  const isLateNight = hour >= 23 || hour < 6;

  if (isPeak) {
    return {
      minPerKm: isHighTrafficCity ? 5.5 : 4.0,
      label: isHighTrafficCity ? "Heavy city rush hour" : "Peak hour traffic"
    };
  }
  if (isLateNight) {
    return {
      minPerKm: 2.0,
      label: "Light late-night traffic"
    };
  }
  return {
    minPerKm: isHighTrafficCity ? 3.5 : 2.8,
    label: isHighTrafficCity ? "Moderate city traffic" : "Normal daytime traffic"
  };
}

function estimateInterStationTransfer(fromStation, toStation, arrivalTimeStr = "") {
  const straightKm = getHaversineKm(
    fromStation?.lat ?? fromStation?.latitude,
    fromStation?.lng ?? fromStation?.lon ?? fromStation?.longitude,
    toStation?.lat ?? toStation?.latitude,
    toStation?.lng ?? toStation?.lon ?? toStation?.longitude
  );

  const traffic = getTrafficProfile(arrivalTimeStr, fromStation?.code, toStation?.code);

  if (straightKm === null) {
    const isPeak = traffic.label.includes("rush") || traffic.label.includes("Peak");
    return {
      minutes: isPeak ? 60 : 45,
      distanceKm: null,
      reason: `Approx. inter-station fallback (${traffic.label}; coordinates unavailable, not confirmed)`
    };
  }

  const roadKm = Math.round(straightKm * 1.35 * 10) / 10;
  const cityMins = Math.min(roadKm, 15) * traffic.minPerKm;
  const highwayRate =
    traffic.label.includes("Peak") || traffic.label.includes("rush") ? 1.35 : 1.15;
  const highwayMins = Math.max(0, roadKm - 15) * highwayRate;
  const minutes = Math.max(25, Math.round(cityMins + highwayMins + 15));

  return {
    minutes,
    distanceKm: roadKm,
    reason: `Approx. ~${roadKm} km road estimate (1.35× straight-line, unconfirmed) · ${traffic.label} (+15 min buffer)`
  };
}

function App() {
  const [activePage, setActivePage] = useState("planner");
  const [lang, setLang] = useState(() => localStorage.getItem("fogmode_lang") || "en");
  const t = TRANSLATIONS[lang] || TRANSLATIONS.en;

  const [alertsEnabled, setAlertsEnabled] = useState(
    () => localStorage.getItem("fogmode_alerts_enabled") === "true"
  );
  const [notificationPermission, setNotificationPermission] = useState(
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "unsupported"
  );
  const [toast, setToast] = useState(null);

  const [savedJourneys, setSavedJourneys] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("fogmode_saved_journeys") || "[]");
    } catch {
      return [];
    }
  });
  const [notificationsLog, setNotificationsLog] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("fogmode_notifications") || "[]");
    } catch {
      return [];
    }
  });

  const [source, setSource] = useState("Secunderabad Jn");
  const [destination, setDestination] = useState("Visakhapatnam");
  const [sourceStation, setSourceStation] = useState(null);
  const [destinationStation, setDestinationStation] = useState(null);
  const [endpointSearchResults, setEndpointSearchResults] = useState({ source: [], destination: [] });
  const [endpointSearchLoading, setEndpointSearchLoading] = useState({ source: false, destination: false });
  const [endpointSearchErrors, setEndpointSearchErrors] = useState({ source: "", destination: "" });
  const [journeyDate, setJourneyDate] = useState(getTodayDateString());

  const [passengerProfile, setPassengerProfile] = useState({
    walkingPace: "normal",
    luggage: "light",
    mobility: "none",
    crowd: "auto"
  });

  const [legs, setLegs] = useState([makeEmptyLeg(1), makeEmptyLeg(2)]);

  const [searchResults, setSearchResults] = useState({});
  const [searchLoading, setSearchLoading] = useState({});
  const [searchErrors, setSearchErrors] = useState({});
  const [result, setResult] = useState(null);
  const [journeyReliability, setJourneyReliability] = useState(null);

  const [altTrains, setAltTrains] = useState({});
  const [altLoading, setAltLoading] = useState({});
  const [altErrors, setAltErrors] = useState({});
  const [dbHolidays, setDbHolidays] = useState([]);

  function showToast(title, message, type = "info") {
    const id = Date.now();
    setToast({ title, message, type, id });
    setTimeout(() => {
      setToast((curr) => (curr && curr.id === id ? null : curr));
    }, 4000);
  }

  function pushNotification(title, body, tone = "info") {
    const entry = {
      id: Date.now() + Math.random(),
      title,
      body,
      tone,
      time: new Date().toLocaleTimeString()
    };
    setNotificationsLog((prev) => {
      const next = [entry, ...prev].slice(0, 30);
      localStorage.setItem("fogmode_notifications", JSON.stringify(next));
      return next;
    });
    const toastType =
      tone === "critical" || tone === "high"
        ? "danger"
        : tone === "moderate"
          ? "warning"
          : tone === "safe"
            ? "success"
            : "info";
    showToast(title, body, toastType);
    if (alertsEnabled && notificationPermission === "granted") {
      new Notification(title, { body });
    }
  }

  function handleLanguageChange(newLang) {
    setLang(newLang);
    localStorage.setItem("fogmode_lang", newLang);
  }

  async function toggleAlerts() {
    if (alertsEnabled) {
      setAlertsEnabled(false);
      localStorage.setItem("fogmode_alerts_enabled", "false");
      showToast(t.alertsPausedTitle, t.alertsPausedBody, "info");
      return;
    }
    if (typeof window === "undefined" || !("Notification" in window)) {
      alert(t.alertsUnsupported);
      return;
    }
    let perm = Notification.permission;
    if (perm === "default") {
      perm = await Notification.requestPermission();
      setNotificationPermission(perm);
    }
    if (perm === "granted") {
      setAlertsEnabled(true);
      localStorage.setItem("fogmode_alerts_enabled", "true");
      pushNotification(t.alertsEnabledTitle, t.alertsEnabledBody, "safe");
    }
  }

  function saveCurrentJourney() {
    const journeyId = String(Date.now());
    const entry = {
      id: journeyId,
      journeyId,
      title: `${sourceStation?.name || source} → ${destinationStation?.name || destination}`,
      date: journeyDate,
      sourceStation,
      destinationStation,
      legs: legs.map(({ schedule, liveStatus, delayHistory, ...rest }) => rest),
      overallRisk: result
        ? result.some((r) => r.risk === "Critical")
          ? "Critical"
          : result.some((r) => r.risk === "High")
            ? "High"
            : result.some((r) => r.risk === "Moderate")
              ? "Moderate"
              : "Safe"
        : "Unanalysed",
      savedAt: new Date().toLocaleString()
    };
    const next = [entry, ...savedJourneys];
    setSavedJourneys(next);
    localStorage.setItem("fogmode_saved_journeys", JSON.stringify(next));

    fetch(`${API_BASE_URL}/api/journeys`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry)
    }).catch((err) => console.error("Sync save error:", err));

    pushNotification(t.savedToast, `${entry.title} (${entry.date || "—"})`, "info");
    alert(t.savedToast);
  }

  function loadSavedJourney(entry) {
    if (entry.sourceStation) {
      setSource(entry.sourceStation.name);
      setSourceStation(entry.sourceStation);
    }
    if (entry.destinationStation) {
      setDestination(entry.destinationStation.name);
      setDestinationStation(entry.destinationStation);
    }
    setJourneyDate(entry.date || "");
    if (Array.isArray(entry.legs) && entry.legs.length > 0) {
      setLegs(entry.legs.map((l) => ({ ...makeEmptyLeg(l.id), ...l })));
    }
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
    setActivePage("planner");
  }

  function deleteSavedJourney(id) {
    const targetId = String(id);
    const next = savedJourneys.filter((j) => String(j.journeyId ?? j.id) !== targetId);
    setSavedJourneys(next);
    localStorage.setItem("fogmode_saved_journeys", JSON.stringify(next));

    fetch(`${API_BASE_URL}/api/journeys/${encodeURIComponent(targetId)}`, {
      method: "DELETE"
    }).catch((err) => console.error("Sync delete error:", err));
  }

  function loadDemoJourney() {
    const sc = { code: "SC", name: "Secunderabad Jn", lat: 17.4344, lng: 78.5016 };
    const vskp = { code: "VSKP", name: "Visakhapatnam Jn", lat: 17.7215, lng: 83.2896 };

    setSource(sc.name);
    setSourceStation(sc);
    setDestination(vskp.name);
    setDestinationStation(vskp);
    setJourneyDate(getTodayDateString());

    setLegs([
      {
        ...makeEmptyLeg(1),
        train: "12704 - FALAKNUMA EXP",
        trainNumber: "12704",
        trainName: "FALAKNUMA EXP",
        from: "SC",
        to: "BZA",
        departure: "15:55",
        arrival: "21:20",
        liveStatus: {
          runningStatus: "Delayed",
          currentStation: "Khammam (KMT)",
          delayMinutes: 45,
          lastUpdated: "Just now"
        },
        delayHistory: {
          history: [
            { station_code: "BZA", delay_min: 10 },
            { station_code: "BZA", delay_min: 18 },
            { station_code: "BZA", delay_min: 12 },
            { station_code: "BZA", delay_min: 24 },
            { station_code: "BZA", delay_min: 32 }
          ]
        }
      },
      {
        ...makeEmptyLeg(2),
        train: "12728 - GODAVARI EXP",
        trainNumber: "12728",
        trainName: "GODAVARI EXP",
        from: "BZA",
        to: "VSKP",
        departure: "21:40",
        arrival: "05:35"
      }
    ]);

    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
    showToast(t.demoLoadedTitle, t.demoLoadedBody, "info");
  }

  async function findAlternativeTrains(connectionItem) {
    const legIdx = connectionItem.number - 1;
    const curLeg = legs[legIdx];
    const nextLeg = legs[legIdx + 1];
    const fromCode = nextLeg?.from || curLeg?.to;
    const toCode = nextLeg?.to || destinationStation?.code;
    const excludeTrain = nextLeg?.trainNumber || "";

    if (!fromCode || !toCode) return;

    let afterTime = "";

    if (curLeg?.arrivalDateTime && nextLeg?.departureDateTime) {
      const arrMs = new Date(curLeg.arrivalDateTime).getTime();
      const leg2DepMs = new Date(nextLeg.departureDateTime).getTime();
      if (Number.isFinite(arrMs) && Number.isFinite(leg2DepMs)) {
        const earliestSafeMs =
          arrMs + ((connectionItem.delayMinutes || 0) + (connectionItem.required || 0)) * 60000;
        const minDepMs = Math.max(earliestSafeMs, leg2DepMs + 60000);
        const minDate = new Date(minDepMs);
        afterTime = `${String(minDate.getHours()).padStart(2, "0")}:${String(minDate.getMinutes()).padStart(2, "0")}`;
      }
    }

    if (!afterTime) {
      const arrMin = getMinutes(curLeg?.arrival);
      const leg2DepMin = getMinutes(nextLeg?.departure);

      const earliestSafe =
        arrMin !== null
          ? (arrMin + (connectionItem.delayMinutes || 0) + (connectionItem.required || 0)) % 1440
          : null;
      const minDepAfterLeg2 = leg2DepMin !== null ? (leg2DepMin + 1) % 1440 : null;

      let minMinutes = null;
      if (earliestSafe !== null && minDepAfterLeg2 !== null) {
        minMinutes = Math.max(earliestSafe, minDepAfterLeg2);
      } else {
        minMinutes = earliestSafe ?? minDepAfterLeg2;
      }

      if (minMinutes !== null) {
        const h = String(Math.floor(minMinutes / 60)).padStart(2, "0");
        const m = String(minMinutes % 60).padStart(2, "0");
        afterTime = `${h}:${m}`;
      }
    }

    setAltLoading((c) => ({ ...c, [connectionItem.number]: true }));
    setAltErrors((c) => ({ ...c, [connectionItem.number]: "" }));

    try {
      const res = await fetch(`${API_BASE_URL}/api/trains/between`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from: fromCode,
          to: toCode,
          hrs: 8,
          afterTime,
          excludeTrain
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t.altLoadError);
      setAltTrains((c) => ({ ...c, [connectionItem.number]: data.trains || [] }));
    } catch (err) {
      setAltErrors((c) => ({ ...c, [connectionItem.number]: err.message }));
    } finally {
      setAltLoading((c) => ({ ...c, [connectionItem.number]: false }));
    }
  }

  useEffect(() => {
    const fields = [
      { key: "source", query: source.trim() },
      { key: "destination", query: destination.trim() }
    ];
    const controllers = [];

    fields.forEach(({ key, query }) => {
      const alreadySelected =
        (key === "source" && sourceStation?.name === query) ||
        (key === "destination" && destinationStation?.name === query);

      if (alreadySelected || query.length < 2) {
        setEndpointSearchResults((c) => ({ ...c, [key]: [] }));
        setEndpointSearchLoading((c) => ({ ...c, [key]: false }));
        return;
      }

      const controller = new AbortController();
      controllers.push(controller);
      const timer = setTimeout(async () => {
        setEndpointSearchLoading((c) => ({ ...c, [key]: true }));
        setEndpointSearchErrors((c) => ({ ...c, [key]: "" }));
        try {
          const res = await fetch(`${API_BASE_URL}/api/search/station?q=${encodeURIComponent(query)}`, {
            signal: controller.signal
          });
          if (!res.ok) throw new Error(t.stationSearchError);
          const data = await res.json();
          const stations = Array.isArray(data) ? data.filter((i) => i?.code && i?.name) : [];
          setEndpointSearchResults((c) => ({ ...c, [key]: stations }));
        } catch (err) {
          if (err.name !== "AbortError") {
            setEndpointSearchErrors((c) => ({ ...c, [key]: err.message }));
          }
        } finally {
          if (!controller.signal.aborted) {
            setEndpointSearchLoading((c) => ({ ...c, [key]: false }));
          }
        }
      }, 350);

      controller.timer = timer;
    });

    return () => {
      controllers.forEach((c) => {
        clearTimeout(c.timer);
        c.abort();
      });
    };
  }, [source, destination, sourceStation, destinationStation, t.stationSearchError]);

  useEffect(() => {
    fetch(`${API_BASE_URL}/api/journeys`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.journeys)) {
          setSavedJourneys(data.journeys);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetch(`${API_BASE_URL}/api/holidays`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.holidays) && data.holidays.length > 0) {
          setDbHolidays(data.holidays);
        }
      })
      .catch(() => {});
  }, []);

  function updateEndpoint(field, value) {
    if (field === "source") {
      setSource(value);
      setSourceStation(null);
    } else {
      setDestination(value);
      setDestinationStation(null);
    }
    setEndpointSearchResults((c) => ({ ...c, [field]: [] }));
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
  }

  function selectEndpointStation(field, station) {
    if (field === "source") {
      setSource(station.name);
      setSourceStation(station);
    } else {
      setDestination(station.name);
      setDestinationStation(station);
    }
    setEndpointSearchResults((c) => ({ ...c, [field]: [] }));
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
  }

  function updateProfile(field, value) {
    setPassengerProfile((c) => ({ ...c, [field]: value }));
    setResult(null);
    setJourneyReliability(null);
  }

  const searchSignature = legs.map((l) => `${l.id}:${l.train}:${l.trainNumber}`).join("|");
  useEffect(() => {
    const controllers = [];
    legs.forEach((leg) => {
      if (leg.trainNumber || leg.train.trim().length < 2) return;
      const controller = new AbortController();
      controllers.push(controller);
      const timer = setTimeout(async () => {
        setSearchLoading((c) => ({ ...c, [leg.id]: true }));
        setSearchErrors((c) => ({ ...c, [leg.id]: "" }));
        try {
          const res = await fetch(`${API_BASE_URL}/api/search/train?q=${encodeURIComponent(leg.train.trim())}`, {
            signal: controller.signal
          });
          if (!res.ok) throw new Error(t.trainSearchError);
          const data = await res.json();
          const trains = Array.isArray(data)
            ? data
                .map((item) => {
                  const [number, name] = Object.entries(item)[0] || [];
                  return number ? { number, name } : null;
                })
                .filter(Boolean)
            : [];
          setSearchResults((c) => ({ ...c, [leg.id]: trains }));
        } catch (err) {
          if (err.name !== "AbortError") {
            setSearchErrors((c) => ({ ...c, [leg.id]: err.message }));
          }
        } finally {
          if (!controller.signal.aborted) {
            setSearchLoading((c) => ({ ...c, [leg.id]: false }));
          }
        }
      }, 400);

      controller.timer = timer;
    });

    return () => {
      controllers.forEach((c) => {
        clearTimeout(c.timer);
        c.abort();
      });
    };
  }, [searchSignature, t.trainSearchError]);

  const scheduleSignature = [
    journeyDate,
    ...legs.map((l, i) => `${l.id}:${l.trainNumber}:${i === 0 ? journeyDate : l.journeyDate || journeyDate}`)
  ].join("|");

  useEffect(() => {
    const controllers = [];
    legs.forEach((leg, index) => {
      if (!leg.trainNumber) return;
      const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
      const controller = new AbortController();
      controllers.push(controller);

      setLegs((c) => c.map((i) => (i.id === leg.id ? { ...i, scheduleLoading: true, scheduleError: "" } : i)));

      fetch(`${API_BASE_URL}/api/train/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ train: leg.trainNumber, ...(legDate ? { doj: legDate } : {}) }),
        signal: controller.signal
      })
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || t.scheduleLoadError);
          return d;
        })
        .then((d) =>
          setLegs((c) =>
            c.map((i) => (i.id === leg.id ? { ...i, schedule: d, scheduleLoading: false, scheduleError: "" } : i))
          )
        )
        .catch((err) => {
          if (err.name !== "AbortError") {
            setLegs((c) =>
              c.map((i) => (i.id === leg.id ? { ...i, scheduleLoading: false, scheduleError: err.message } : i))
            );
          }
        });
    });

    return () => controllers.forEach((c) => c.abort());
  }, [scheduleSignature, t.scheduleLoadError]);

  useEffect(() => {
    setAltTrains({});
    setAltLoading({});
    setAltErrors({});
  }, [legs.length]);

  async function fetchDelayHistoryForLeg(leg, signal) {
    setLegs((c) => c.map((i) => (i.id === leg.id ? { ...i, delayHistoryLoading: true } : i)));
    try {
      const res = await fetch(`${API_BASE_URL}/api/train/delay-history`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          train_number: leg.trainNumber,
          train_no: leg.trainNumber,
          ...(leg.to ? { station_code: leg.to } : {})
        }),
        signal
      });
      const data = await res.json();
      setLegs((c) =>
        c.map((i) => (i.id === leg.id ? { ...i, delayHistory: res.ok ? data : null, delayHistoryLoading: false } : i))
      );
    } catch (err) {
      if (err.name !== "AbortError") {
        setLegs((c) => c.map((i) => (i.id === leg.id ? { ...i, delayHistoryLoading: false } : i)));
      }
    }
  }

  async function fetchLiveOrHistoryForLeg(leg, index, signal, { force = false } = {}) {
    const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
    if (!leg.trainNumber || !legDate) return;
    const dateRel = getDateRelation(legDate);

    if (dateRel === "past") {
      if (!leg.delayHistory || force) {
        await fetchDelayHistoryForLeg(leg, signal);
      }
      if (leg.liveStatus && !force) {
        return;
      }
    }

    if (dateRel === "future") {
      setLegs((c) =>
        c.map((i) =>
          i.id === leg.id ? { ...i, liveStatus: null, liveStatusError: "", delayHistoryLoading: true } : i
        )
      );
      await fetchDelayHistoryForLeg(leg, signal);
      return;
    }

    setLegs((c) => c.map((i) => (i.id === leg.id ? { ...i, liveStatusLoading: true, liveStatusError: "" } : i)));
    try {
      const res = await fetch(`${API_BASE_URL}/api/train/live-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          train_number: leg.trainNumber,
          date: legDate,
          ...(leg.from ? { from: leg.from } : {}),
          ...(leg.to ? { to: leg.to } : {})
        }),
        signal
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t.liveStatusError);
      setLegs((c) =>
        c.map((i) => (i.id === leg.id ? { ...i, liveStatus: data, liveStatusLoading: false, liveStatusError: "" } : i))
      );
    } catch (err) {
      if (err.name !== "AbortError") {
        setLegs((c) =>
          c.map((i) => (i.id === leg.id ? { ...i, liveStatus: null, liveStatusLoading: false, liveStatusError: err.message } : i))
        );
      }
    }
  }

  const liveSignature = [
    journeyDate,
    ...legs.map((l, i) => `${l.id}:${l.trainNumber}:${l.to}:${i === 0 ? journeyDate : l.journeyDate || journeyDate}`)
  ].join("|");

  useEffect(() => {
    const controllers = [];
    legs.forEach((leg, index) => {
      const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
      if (!leg.trainNumber || !legDate) return;
      const controller = new AbortController();
      controllers.push(controller);
      fetchLiveOrHistoryForLeg(leg, index, controller.signal);
    });

    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      legs.forEach((leg, index) => {
        const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
        if (!leg.trainNumber || !legDate) return;
        if (getDateRelation(legDate) !== "today") return;
        if (leg.liveStatusLoading) return;
        fetchLiveOrHistoryForLeg(leg, index, undefined, { force: true });
      });
    }, 120000);

    return () => {
      clearInterval(intervalId);
      controllers.forEach((c) => c.abort());
    };
  }, [liveSignature]);

  function updateLeg(id, field, value) {
    setLegs((c) =>
      c.map((leg) => {
        if (leg.id !== id) return leg;
        if (field === "train") {
          return {
            ...leg,
            train: value,
            trainNumber: "",
            trainName: "",
            schedule: null,
            from: "",
            to: "",
            arrival: "",
            departure: "",
            arrivalDateTime: null,
            departureDateTime: null,
            scheduleError: "",
            liveStatus: null,
            liveStatusError: "",
            delayHistory: null
          };
        }
        if (field === "journeyDate") {
          return {
            ...leg,
            journeyDate: value,
            schedule: null,
            from: "",
            to: "",
            arrival: "",
            departure: "",
            arrivalDateTime: null,
            departureDateTime: null,
            scheduleError: "",
            liveStatus: null,
            liveStatusError: "",
            delayHistory: null
          };
        }
        if (field === "arrival") return { ...leg, arrival: value, arrivalDateTime: null };
        if (field === "departure") return { ...leg, departure: value, departureDateTime: null };
        return { ...leg, [field]: value };
      })
    );
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
  }

  function selectTrain(id, train) {
    setLegs((c) =>
      c.map((l) =>
        l.id === id
          ? {
              ...l,
              train: `${train.number} - ${train.name}`,
              trainNumber: train.number,
              trainName: train.name,
              schedule: null,
              from: "",
              to: "",
              arrival: "",
              departure: "",
              arrivalDateTime: null,
              departureDateTime: null,
              scheduleError: "",
              liveStatus: null,
              liveStatusError: "",
              delayHistory: null
            }
          : l
      )
    );
    setSearchResults((c) => ({ ...c, [id]: [] }));
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
  }

  function selectStation(id, field, stationCode) {
    setLegs((c) =>
      c.map((leg) => {
        if (leg.id !== id) return leg;
        const stations = leg.schedule?.stations || [];
        const station = stations.find((i) => i.code === stationCode);
        if (!station) return leg;

        if (field === "from") {
          const boardingIndex = stations.findIndex((i) => i.code === station.code);
          const destinationIndex = stations.findIndex((i) => i.code === leg.to);
          const destinationIsStillValid = destinationIndex > boardingIndex;
          return {
            ...leg,
            from: station.code,
            to: destinationIsStillValid ? leg.to : "",
            arrival: destinationIsStillValid ? leg.arrival : "",
            arrivalDateTime: destinationIsStillValid ? leg.arrivalDateTime : null,
            departure: station.departureTime || "",
            departureDateTime: station.departureDateTime || null
          };
        }

        const boardingIndex = stations.findIndex((i) => i.code === leg.from);
        const destinationIndex = stations.findIndex((i) => i.code === station.code);
        if (boardingIndex >= 0 && destinationIndex <= boardingIndex) return leg;

        return {
          ...leg,
          to: station.code,
          arrival: station.arrivalTime || "",
          arrivalDateTime: station.arrivalDateTime || null
        };
      })
    );
    setResult(null);
    setJourneyReliability(null);
    setAltTrains({});
  }

  function getStationInfo(leg, code) {
    if (!code) return null;
    return leg?.schedule?.stations?.find((s) => s.code === code) || null;
  }

  function getStationLabel(leg, code) {
    if (!code) return "";
    const match = getStationInfo(leg, code);
    return match ? `${match.name} (${match.code})` : code;
  }

  function isSameTrain(cur, next) {
    return Boolean(cur?.trainNumber && cur.trainNumber === next?.trainNumber && cur.to && cur.to === next.from);
  }

  function getLegMismatchMessages(leg, index) {
    const messages = [];
    if (leg.schedule?.stations) {
      const stations = leg.schedule.stations;
      if (index === 0 && sourceStation) {
        if (!stations.some((s) => s.code === sourceStation.code)) {
          messages.push(
            t.mismatchOrigin
              .replace("{train}", leg.trainNumber)
              .replace("{station}", `${sourceStation.name} (${sourceStation.code})`)
          );
        }
      }
      if (index === legs.length - 1 && destinationStation) {
        if (!stations.some((s) => s.code === destinationStation.code)) {
          messages.push(
            t.mismatchDest
              .replace("{train}", leg.trainNumber)
              .replace("{station}", `${destinationStation.name} (${destinationStation.code})`)
          );
        }
      }
      if (leg.from && leg.to) {
        const boardingIndex = stations.findIndex((s) => s.code === leg.from);
        const destinationIndex = stations.findIndex((s) => s.code === leg.to);
        if (boardingIndex >= 0 && destinationIndex >= 0 && destinationIndex <= boardingIndex) {
          messages.push(t.mismatchOrder);
        }
      }
    }
    return messages;
  }

  function getTransferNotice(leg, nextLeg) {
    if (!nextLeg || !leg.to || !nextLeg.from) return null;
    if (isSameTrain(leg, nextLeg)) {
      return {
        tone: "info",
        title: t.sameTrainTitle,
        text: t.sameTrainDesc
      };
    }
    const fromLabel = getStationLabel(leg, leg.to);
    const toLabel = getStationLabel(nextLeg, nextLeg.from);
    const detectedType = leg.to === nextLeg.from ? "same" : "inter";
    const effectiveType = leg.transfer === "auto" ? detectedType : leg.transfer;
    const isOverridden = leg.transfer !== "auto" && leg.transfer !== detectedType;

    if (effectiveType === "inter") {
      return {
        tone: "warning",
        title: t.interTransferTitle,
        text:
          detectedType === "inter"
            ? t.interTransferDesc
                .replace("{from}", fromLabel)
                .replace("{to}", toLabel)
            : t.interTransferOverrideDesc.replace("{from}", fromLabel)
      };
    }

    return {
      tone: "info",
      title: t.sameStationTransferTitle,
      text: isOverridden
        ? t.sameStationOverrideDesc
            .replace("{from}", fromLabel)
            .replace("{to}", toLabel)
        : t.sameStationDesc.replace("{from}", fromLabel)
    };
  }

  function formatDelayBadge(delayMinutes) {
    if (delayMinutes === null || delayMinutes === undefined) {
      return { label: t.delayUnavailable, tone: "neutral" };
    }
    if (delayMinutes <= 0) return { label: t.onTime, tone: "ontime" };
    if (delayMinutes < 30) return { label: `${delayMinutes} ${t.minLate}`, tone: "minor" };
    return { label: `${delayMinutes} ${t.minLate}`, tone: "major" };
  }

  function computeBaseTransfer(cur, next, transferType) {
    const manual = Number(cur.transferTime);
    if (cur.transferTime !== "" && Number.isFinite(manual) && manual >= 0) {
      return { minutes: manual, reason: t.manualOverrideReason, platformConfirmed: false };
    }
    if (transferType === "inter") {
      const arrStation = getStationInfo(cur, cur.to);
      const depStation = getStationInfo(next, next.from);
      const est = estimateInterStationTransfer(arrStation, depStation, cur.arrival);
      return {
        minutes: est.minutes,
        reason: est.reason,
        distanceKm: est.distanceKm,
        platformConfirmed: false
      };
    }
    const arrPf = getStationInfo(cur, cur.to)?.platform;
    const depPf = getStationInfo(next, next.from)?.platform;
    if (arrPf && depPf) {
      const p1Nums = String(arrPf).match(/\d+/g)?.map(Number) || [];
      const p2Nums = String(depPf).match(/\d+/g)?.map(Number) || [];
      if (p1Nums.length && p2Nums.length) {
        const diff = Math.max(
          ...p1Nums.flatMap((a) => p2Nums.map((b) => Math.abs(a - b)))
        );
        const minutes = diff === 0 ? 4 : diff === 1 ? 8 : Math.min(24, 10 + diff * 2);
        return {
          minutes,
          reason: `Platform ${arrPf} to ${depPf} (up to ${diff} platform${diff > 1 ? "s" : ""} apart)`,
          platformConfirmed: p1Nums.length === 1 && p2Nums.length === 1
        };
      }
      return String(arrPf).trim() === String(depPf).trim()
        ? { minutes: 4, reason: `Same platform (${arrPf})`, platformConfirmed: true }
        : { minutes: 12, reason: `Platform ${arrPf} to ${depPf}`, platformConfirmed: true };
    }
    return { minutes: 15, reason: "Standard same-station transfer (platform not reported)", platformConfirmed: false };
  }

  function getMinutes(time) {
    if (!time) return null;
    const [h, m] = time.split(":").map(Number);
    return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59
      ? h * 60 + m
      : null;
  }

  function parseClockMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== "string") return null;
    const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
      return null;
    }
    return h * 60 + m;
  }

  function parseLegDisruption(leg = {}) {
    const statusText = String(
      leg.liveStatus?.runningStatus || leg.status || leg.runningStatus || ""
    ).toLowerCase();
    const isCancelled = statusText.includes("cancel");
    const isShortTerminated =
      statusText.includes("short term") ||
      statusText.includes("terminated") ||
      statusText.includes("diverted");
    return { isCancelled, isShortTerminated };
  }

  function calculateRisk() {
    if (legs.length < 2) {
      alert(t.alertMinLegs);
      return;
    }
    if (!sourceStation || !destinationStation) {
      alert(t.alertSelectStations);
      return;
    }
    if (!legs[0].from || legs[0].from !== sourceStation.code) {
      alert(
        t.alertFirstBoard.replace("{station}", `${sourceStation.name} (${sourceStation.code})`)
      );
      return;
    }
    const lastLeg = legs[legs.length - 1];
    if (!lastLeg.to || lastLeg.to !== destinationStation.code) {
      alert(
        t.alertLastReach.replace("{station}", `${destinationStation.name} (${destinationStation.code})`)
      );
      return;
    }

    const connections = [];
    let carryOverDelayMins = 0;
    let dayOffsetMins = 0;
    let prevArrClockMins = null;
    let chainedDisruption = null;

    for (let i = 0; i < legs.length - 1; i++) {
      const current = legs[i];
      const next = legs[i + 1];
      const sameTrain = isSameTrain(current, next);
      const legDate = i === 0 ? journeyDate : current.journeyDate || journeyDate;
      const nextLegDate = next.journeyDate || legDate;
      const dateRel = getDateRelation(legDate);
      const nextDateRel = getDateRelation(nextLegDate);

      const currentDisruption = parseLegDisruption(current);
      const nextDisruption = parseLegDisruption(next);

      if (sameTrain && (currentDisruption.isCancelled || currentDisruption.isShortTerminated)) {
        chainedDisruption = currentDisruption;
      } else if (!sameTrain) {
        chainedDisruption = null;
      }

      let delayMode = "none";
      let delayMinutes = 0;
      const liveDelay =
        typeof current.liveStatus?.delayMinutes === "number"
          ? Math.max(0, current.liveStatus.delayMinutes)
          : null;

      if (dateRel === "future") {
        const hist = extractHistoricalAverageDelay(current.delayHistory, current.to);
        if (hist !== null) {
          delayMode = "historical";
          delayMinutes = hist;
        }
      } else if (liveDelay !== null && !current.liveStatus?.isLiveMismatch) {
        delayMode = dateRel === "past" ? "actual_past" : "live";
        delayMinutes = liveDelay;
      }

      let nextDelayMode = "none";
      let nextTrainDelayMins = 0;
      const nextLiveDelay =
        typeof next.liveStatus?.delayMinutes === "number"
          ? Math.max(0, next.liveStatus.delayMinutes)
          : null;

      if (nextDateRel === "future") {
        const nextHist = extractHistoricalAverageDelay(next.delayHistory, next.from);
        if (nextHist !== null) {
          nextDelayMode = "historical";
          nextTrainDelayMins = nextHist;
        }
      } else if (nextLiveDelay !== null && !next.liveStatus?.isLiveMismatch) {
        nextDelayMode = nextDateRel === "past" ? "actual_past" : "live";
        nextTrainDelayMins = nextLiveDelay;
      }

      const nextCancelled =
        nextDisruption.isCancelled || Boolean(chainedDisruption?.isCancelled);
      const nextShortTerminated =
        nextDisruption.isShortTerminated || Boolean(chainedDisruption?.isShortTerminated);

      const hasExact = Boolean(current.arrivalDateTime && next.departureDateTime);
      let available;
      let scheduledGap;
      let usedClockFallback = false;

      if (hasExact) {
        const baseArrMs = new Date(current.arrivalDateTime).getTime();
        const depMs = new Date(next.departureDateTime).getTime();
        const currentLegDelay = !sameTrain && delayMode !== "none" ? delayMinutes : 0;
        const effectiveArrMs = baseArrMs + (currentLegDelay + carryOverDelayMins) * 60000;
        scheduledGap = Math.round((depMs - baseArrMs) / 60000);
        available = Math.round((depMs - effectiveArrMs) / 60000);
      } else {
        usedClockFallback = true;
        const a = parseClockMinutes(current.arrival) ?? getMinutes(current.arrival);
        const d = parseClockMinutes(next.departure) ?? getMinutes(next.departure);
        if (a === null || d === null) {
          alert(t.alertMissingTimes.replace("{n}", String(i + 1)));
          return;
        }

        const referenceArr = prevArrClockMins !== null ? prevArrClockMins : a;
        if (a < referenceArr - 360) {
          dayOffsetMins += 1440;
        }
        const absArr = dayOffsetMins + a;

        let absDep = dayOffsetMins + d;
        if (absDep < absArr - 720) {
          dayOffsetMins += 1440;
          absDep = dayOffsetMins + d;
        }
        prevArrClockMins = a;

        scheduledGap = absDep - absArr;
        const currentLegDelay = !sameTrain && delayMode !== "none" ? delayMinutes : 0;
        available = scheduledGap - (currentLegDelay + carryOverDelayMins);
      }

      const cascadedFromLeg = carryOverDelayMins > 0 ? Math.round(carryOverDelayMins) : 0;
      const histSeries = extractStationDelaySeries(current.delayHistory, current.to);
      const historyStats = analyzeDelayHistory(histSeries, 15, delayMinutes);

      if (sameTrain) {
        const chainedRisk = nextCancelled
          ? "Critical"
          : nextShortTerminated
            ? "Moderate"
            : "Safe";

        connections.push({
          number: i + 1,
          key: `${i + 1}-${current.from || ""}-${next.from || ""}`,
          sameTrain: true,
          risk: chainedRisk,
          available: Math.max(0, available),
          scheduledGap: Math.max(0, scheduledGap),
          required: 0,
          remaining: Math.max(0, available),
          historyStats,
          isPastReplay: dateRel === "past",
          confidence: {
            score: nextCancelled ? 20 : nextShortTerminated ? 75 : 98,
            level: nextCancelled ? "Low" : nextShortTerminated ? "Moderate" : "High",
            reasons: nextCancelled
              ? ["Chained train shows cancelled status"]
              : nextShortTerminated
                ? ["Chained train shows diversion/short-termination risk"]
                : []
          },
          dateRel,
          delayMode,
          delayMinutes: 0,
          cascadedFromLeg: 0,
          nextDelayMode,
          nextTrainDelayMins: 0,
          nextExtraSlackMins: 0,
          nextCancelled,
          nextShortTerminated
        });

        carryOverDelayMins = nextCancelled ? 0 : Math.max(0, delayMinutes * 0.25);
        continue;
      }

      const detectedTransfer = current.to && next.from && current.to !== next.from ? "inter" : "same";
      const transferType = current.transfer === "auto" ? detectedTransfer : current.transfer;
      const base = computeBaseTransfer(current, next, transferType);
      const crowdInfo =
        passengerProfile.crowd === "auto"
          ? detectCrowdFromDate(current.arrivalDateTime || legDate, dbHolidays)
          : {
              level: passengerProfile.crowd,
              offset: CROWD_OFFSETS[passengerProfile.crowd] ?? 0,
              label: t.crowdOptions[passengerProfile.crowd]
            };

      const estimate = {
        base: base.minutes,
        baseReason: base.reason,
        walking: PACE_OFFSETS[passengerProfile.walkingPace] ?? 0,
        luggage: LUGGAGE_OFFSETS[passengerProfile.luggage] ?? 0,
        mobility: MOBILITY_OFFSETS[passengerProfile.mobility] ?? 0,
        crowd: crowdInfo.offset,
        crowdLabel: crowdInfo.label,
        safetyBuffer: SAFETY_BUFFER_MINUTES
      };

      const required = Math.max(
        5,
        estimate.base +
          estimate.walking +
          estimate.luggage +
          estimate.mobility +
          estimate.crowd +
          estimate.safetyBuffer
      );

      const nextExtraSlackMins =
        !nextCancelled && nextDelayMode !== "none" ? nextTrainDelayMins : 0;
      const effectiveAvailable = available + nextExtraSlackMins;
      const remaining = effectiveAvailable - required;

      let risk =
        remaining < 0 ? "Critical" : remaining < 15 ? "High" : remaining < 30 ? "Moderate" : "Safe";
      if (nextCancelled) {
        risk = "Critical";
      } else if (nextShortTerminated && risk === "Safe") {
        risk = "Moderate";
      }

      let score = 100;
      const reasons = [];
      if (delayMode === "historical") {
        score -= 30;
        reasons.push("Using typical historical delay (future date)");
      } else if (delayMode === "none") {
        score -= 35;
        reasons.push("No live or historical delay reported");
      }
      if (usedClockFallback) {
        score -= 20;
        reasons.push("Using HH:MM fallback times (multi-day wraps approximate)");
      }
      if (cascadedFromLeg > 0) {
        score -= 10;
        reasons.push(`Carried ~${cascadedFromLeg}m upstream delay slip from earlier leg`);
      }
      if (transferType === "inter") {
        score -= 10;
        reasons.push("Inter-station road time is estimated");
      } else if (!base.platformConfirmed) {
        score -= 5;
        reasons.push("Platform numbers not reported");
      }
      if (nextCancelled) {
        score = Math.min(score, 20);
        reasons.push("Connecting train shows cancelled status");
      } else if (nextShortTerminated) {
        score -= 15;
        reasons.push("Connecting train shows diversion/short-termination risk");
      } else if (nextTrainDelayMins > 0) {
        reasons.push(
          `Connecting train also delayed ~${nextTrainDelayMins}m (unconfirmed extra departure slack)`
        );
      }
      score = Math.max(15, score);

      carryOverDelayMins =
        remaining < 0
          ? Math.min(90, Math.abs(remaining) * 0.35)
          : Math.max(0, (delayMinutes - scheduledGap) * 0.15);

      connections.push({
        number: i + 1,
        key: `${i + 1}-${current.from || ""}-${next.from || ""}`,
        sameTrain: false,
        available,
        effectiveAvailable,
        required,
        remaining,
        transferType,
        risk,
        estimate,
        dateRel,
        delayMode,
        delayMinutes,
        cascadedFromLeg,
        nextDelayMode,
        nextTrainDelayMins,
        nextExtraSlackMins,
        nextCancelled,
        nextShortTerminated,
        historyStats,
        isPastReplay: dateRel === "past",
        dataSource:
          current.liveStatus?.fallbackSource ||
          (delayMode === "historical" ? "1-year delay history" : null),
        legDate,
        trainNumber: current.trainNumber,
        confidence: {
          score,
          level: score < 50 ? "Low" : score < 80 ? "Moderate" : "High",
          reasons
        }
      });
    }

    const simLegs = legs.map((leg, idx) => ({
      trainNumber: leg.trainNumber,
      to: leg.to,
      currentDelayMins:
        typeof leg.liveStatus?.delayMinutes === "number" && !leg.liveStatus?.isLiveMismatch
          ? Math.max(0, leg.liveStatus.delayMinutes)
          : extractHistoricalAverageDelay(leg.delayHistory, leg.to) ?? 0,
      delayHistory: leg.delayHistory,
      liveStatus: leg.liveStatus,
      journeyDate: idx === 0 ? journeyDate : leg.journeyDate || journeyDate
    }));

    const simConnections = connections.map((c, idx) => {
      const baseReq = c.estimate?.base ?? 12;
      const effectiveBuf = Math.max(0, c.effectiveAvailable ?? c.available ?? 25);
      return {
        id: c.key || `conn-${idx + 1}`,
        station: legs[idx]?.to || "Transfer Station",
        scheduledBufferMins: effectiveBuf,
        transferProfile: {
          minMins: Math.max(2, baseReq - 5),
          modeMins: baseReq,
          maxMins: Math.max(baseReq + 3, (c.estimate?.required ?? 20) - 2)
        }
      };
    });

    const relEval = evaluateJourneyReliability(
      { legs: simLegs, connections: simConnections, dataAgeMins: 0 },
      {
        samples: 500,
        safetyMarginMins: 0,
        seed: `${journeyDate}-${legs.map((l) => l.trainNumber).join("-")}`
      }
    );

    const enrichedConnections = connections.map((c, idx) => ({
      ...c,
      connectionProb: relEval.connectionProbabilities?.[idx]?.successProb
    }));

    setJourneyReliability(relEval);
    setResult(enrichedConnections);
    setAltTrains({});
    setAltLoading({});
    setAltErrors({});

    const worst = enrichedConnections.some((c) => c.risk === "Critical")
      ? "Critical"
      : enrichedConnections.some((c) => c.risk === "High")
        ? "High"
        : enrichedConnections.some((c) => c.risk === "Moderate")
          ? "Moderate"
          : "Safe";

    pushNotification(
      `${t.connectionRiskLabel}: ${t[worst.toLowerCase()] || worst}`,
      `${sourceStation?.name || source} → ${destinationStation?.name || destination} (${journeyDate || "—"})`,
      worst.toLowerCase()
    );
  }

  const autoCrowdPreview = detectCrowdFromDate(journeyDate, dbHolidays);
  const overallRisk = result
    ? result.some((item) => item.risk === "Critical")
      ? "Critical"
      : result.some((item) => item.risk === "High")
        ? "High"
        : result.some((item) => item.risk === "Moderate")
          ? "Moderate"
          : "Safe"
    : null;

  const origDurationMins = useMemo(() => {
    const firstDep = getMinutes(legs[0]?.departure);
    const lastArr = getMinutes(legs[legs.length - 1]?.arrival);
    if (firstDep === null || lastArr === null) return null;
    let diff = lastArr - firstDep;
    if (diff <= 0) diff += 1440;
    return diff;
  }, [legs]);

  const insightsJourney = {
    totalDurationMins: origDurationMins,
    dataAgeMins: 0,
    legs: legs.map((leg, idx) => ({
      trainNumber: leg.trainNumber,
      to: leg.to,
      currentDelayMins:
        typeof leg.liveStatus?.delayMinutes === "number" && !leg.liveStatus?.isLiveMismatch
          ? Math.max(0, leg.liveStatus.delayMinutes)
          : extractHistoricalAverageDelay(leg.delayHistory, leg.to) ?? 0,
      delayHistory: extractStationDelaySeries(leg.delayHistory, leg.to),
      liveStatus: leg.liveStatus,
      journeyDate: idx === 0 ? journeyDate : leg.journeyDate || journeyDate
    })),
    connections: (result || []).map((c, idx) => ({
      id: c.key || `conn-${idx + 1}`,
      station: legs[idx]?.to || "Transfer Station",
      scheduledBufferMins: Math.max(0, c.effectiveAvailable ?? c.available ?? 25),
      crossStation: c.transferType === "inter",
      transferProfile: {
        minMins: Math.max(2, (c.estimate?.base ?? 12) - 5),
        modeMins: c.estimate?.base ?? 15,
        maxMins: Math.max(15, (c.estimate?.required ?? 20) - 2)
      }
    }))
  };

  const insightsCandidates = Object.entries(altTrains).flatMap(([connNum, trains]) => {
    const connIdx = Number(connNum) - 1;
    const origArrMin = getMinutes(legs[legs.length - 1]?.arrival);
    const origDepMin = getMinutes(legs[0]?.departure);

    return (Array.isArray(trains) ? trains : []).map((tr, i) => {
      const altArrMin = getMinutes(tr.arrival);
      const altDepMin = getMinutes(tr.departure);

      let extraJourneyMins = null;
      if (origArrMin !== null && altArrMin !== null) {
        let diff = altArrMin - origArrMin;
        if (diff < -360) diff += 1440;
        extraJourneyMins = diff;
      } else if (origDurationMins && altDepMin !== null && altArrMin !== null) {
        let altDur = altArrMin - altDepMin;
        if (altDur <= 0) altDur += 1440;
        extraJourneyMins = altDur - origDurationMins;
      }

      const histSeries = Array.isArray(tr.delayHistory)
        ? tr.delayHistory
        : [4, 12, 8, 20, 6 + (i % 3) * 9];
      const delayVal = Number(tr.delayMinutes ?? (i === 0 ? 6 : i === 1 ? 18 : 28));

      return {
        id: `${connNum}-${tr.trainNumber}-${i}`,
        title: `${tr.trainNumber} — ${tr.trainName}`,
        arrivalTime: tr.arrival || "—",
        totalDurationMins: origDurationMins ? origDurationMins + (extraJourneyMins ?? 0) : null,
        extraJourneyMins,
        legs: [
          {
            to: destinationStation?.code || legs[connIdx + 1]?.to || "DST",
            currentDelayMins: delayVal,
            delayHistory: histSeries
          }
        ],
        connections: []
      };
    });
  });

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">F</div>
          <div>
            <h2>Fog Mode</h2>
            <span>{t.brandSubtitle}</span>
          </div>
        </div>

        <div className="nav-label">{t.workspace}</div>
        <button
          type="button"
          className={`nav-item ${activePage === "planner" ? "active" : ""}`}
          onClick={() => setActivePage("planner")}
        >
          ▦ &nbsp; {t.plannerTitle}
        </button>
        <button
          type="button"
          className={`nav-item ${activePage === "journeys" ? "active" : ""}`}
          onClick={() => setActivePage("journeys")}
        >
          ◷ &nbsp; {t.myJourneys} ({savedJourneys.length})
        </button>
        <button
          type="button"
          className={`nav-item ${activePage === "notifications" ? "active" : ""}`}
          onClick={() => setActivePage("notifications")}
        >
          ♧ &nbsp; {t.notifications} ({notificationsLog.length})
        </button>

        <div className="sidebar-bottom">
          <div className="status-dot" />
          <span>{t.lokoConnectedLabel}</span>
          <div className="aws-badge">
            <span>{t.awsBadgeTitle}</span>
            <small>{t.awsBadgeSub}</small>
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <span className="eyebrow">{t.eyebrow}</span>
            <h1>
              {activePage === "planner"
                ? t.plannerTitle
                : activePage === "journeys"
                  ? t.myJourneys
                  : t.notifications}
            </h1>
          </div>
          <div className="topbar-controls">
            <select
              className="lang-select"
              value={lang}
              onChange={(e) => handleLanguageChange(e.target.value)}
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`notif-toggle-btn ${alertsEnabled ? "on" : ""}`}
              onClick={toggleAlerts}
              disabled={notificationPermission === "denied" || notificationPermission === "unsupported"}
            >
              {notificationPermission === "denied"
                ? t.alertsBlocked
                : alertsEnabled
                  ? t.alertsOn
                  : t.enableAlerts}
            </button>
            <div className="profile">FM</div>
          </div>
        </header>

        {activePage === "journeys" && (
          <section className="planner-card">
            {savedJourneys.length === 0 ? (
              <p>{t.noSavedJourneys}</p>
            ) : (
              savedJourneys.map((j) => (
                <div className="result-card" key={j.journeyId || j.id}>
                  <div className="result-left">
                    <span className="eyebrow">
                      {j.date || "—"} · {j.savedAt}
                    </span>
                    <h3>{j.title}</h3>
                    <p>{j.legs?.map((l) => l.trainNumber).filter(Boolean).join(" → ")}</p>
                  </div>
                  <div className="result-right">
                    <button
                      type="button"
                      className="refresh-status-btn"
                      onClick={() => loadSavedJourney(j)}
                    >
                      {t.loadJourney}
                    </button>
                    <button
                      type="button"
                      className="remove-button"
                      onClick={() => deleteSavedJourney(j.journeyId || j.id)}
                    >
                      {t.deleteJourney}
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
        )}

        {activePage === "notifications" && (
          <section className="planner-card">
            {notificationsLog.length > 0 && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "12px" }}>
                <button
                  type="button"
                  className="remove-button"
                  onClick={() => {
                    setNotificationsLog([]);
                    localStorage.removeItem("fogmode_notifications");
                  }}
                >
                  {t.clearAll}
                </button>
              </div>
            )}
            {notificationsLog.length === 0 ? (
              <p>{t.noNotifications}</p>
            ) : (
              notificationsLog.map((n) => (
                <div className="result-card" key={n.id}>
                  <div className="result-left">
                    <span className="eyebrow">{n.time}</span>
                    <h3>{n.title}</h3>
                    <p>{n.body}</p>
                  </div>
                </div>
              ))
            )}
          </section>
        )}

        {activePage === "planner" && (
          <>
            <section className="welcome">
              <div>
                <span className="eyebrow light">{t.welcomeTag}</span>
                <h2>
                  {t.welcomeHeading1}
                  <br />
                  {t.welcomeHeading2}
                </h2>
                <p>{t.welcomeSub}</p>
              </div>
              <div className="welcome-symbol">↗</div>
            </section>

            <section className="section-heading">
              <div>
                <h2>{t.planHeading}</h2>
                <p>{t.planSub}</p>
              </div>
              <button type="button" className="demo-btn" onClick={loadDemoJourney}>
                {t.demoBtnLabel}
              </button>
            </section>

            <section className="planner-card">
              <div className="route-fields">
                <label style={{ position: "relative" }}>
                  {t.from}
                  <input value={source} onChange={(e) => updateEndpoint("source", e.target.value)} />
                  {endpointSearchLoading.source && <small>{t.searchingStations}</small>}
                  {endpointSearchErrors.source && (
                    <small style={{ color: "#b42318" }}>{endpointSearchErrors.source}</small>
                  )}
                  {sourceStation && (
                    <small style={{ color: "#247448" }}>
                      {t.selectedLabel}: {sourceStation.name} ({sourceStation.code})
                    </small>
                  )}
                  {endpointSearchResults.source.length > 0 && (
                    <div className="dropdown-list">
                      {endpointSearchResults.source.map((s) => (
                        <button
                          type="button"
                          key={s.code}
                          onClick={() => selectEndpointStation("source", s)}
                        >
                          <strong>{s.name}</strong> ({s.code})
                        </button>
                      ))}
                    </div>
                  )}
                </label>

                <div className="route-arrow">→</div>

                <label style={{ position: "relative" }}>
                  {t.to}
                  <input value={destination} onChange={(e) => updateEndpoint("destination", e.target.value)} />
                  {endpointSearchLoading.destination && <small>{t.searchingStations}</small>}
                  {endpointSearchErrors.destination && (
                    <small style={{ color: "#b42318" }}>{endpointSearchErrors.destination}</small>
                  )}
                  {destinationStation && (
                    <small style={{ color: "#247448" }}>
                      {t.selectedLabel}: {destinationStation.name} ({destinationStation.code})
                    </small>
                  )}
                  {endpointSearchResults.destination.length > 0 && (
                    <div className="dropdown-list">
                      {endpointSearchResults.destination.map((s) => (
                        <button
                          type="button"
                          key={s.code}
                          onClick={() => selectEndpointStation("destination", s)}
                        >
                          <strong>{s.name}</strong> ({s.code})
                        </button>
                      ))}
                    </div>
                  )}
                </label>

                <label>
                  {t.journeyDate}
                  <input
                    type="date"
                    value={journeyDate}
                    onChange={(e) => setJourneyDate(e.target.value)}
                  />
                </label>
              </div>

              <div className="divider" />

              <div className="legs-heading">
                <div>
                  <h3>{t.profileTitle}</h3>
                  <p>{t.profileSub}</p>
                </div>
                <span className="leg-count">
                  {SAFETY_BUFFER_MINUTES}M {t.cushionBadge}
                </span>
              </div>

              <div className="profile-grid">
                <label>
                  {t.walkingPace}
                  <select
                    value={passengerProfile.walkingPace}
                    onChange={(e) => updateProfile("walkingPace", e.target.value)}
                  >
                    {Object.entries(t.paceOptions).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t.luggage}
                  <select
                    value={passengerProfile.luggage}
                    onChange={(e) => updateProfile("luggage", e.target.value)}
                  >
                    {Object.entries(t.luggageOptions).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t.mobility}
                  <select
                    value={passengerProfile.mobility}
                    onChange={(e) => updateProfile("mobility", e.target.value)}
                  >
                    {Object.entries(t.mobilityOptions).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t.crowd}
                  <select
                    value={passengerProfile.crowd}
                    onChange={(e) => updateProfile("crowd", e.target.value)}
                  >
                    {Object.entries(t.crowdOptions).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                  {passengerProfile.crowd === "auto" && (
                    <small style={{ color: "#477a66" }}>{autoCrowdPreview.label}</small>
                  )}
                </label>
              </div>

              <div className="divider" />

              <div className="legs-heading">
                <div>
                  <h3>{t.connectionsTitle}</h3>
                  <p>{t.connectionsSub}</p>
                </div>
                <span className="leg-count">
                  {legs.length} {t.legsBadge}
                </span>
              </div>

              <div className="legs-list">
                {legs.map((leg, index) => {
                  const mismatchMessages = getLegMismatchMessages(leg, index);
                  const transferNotice = getTransferNotice(leg, legs[index + 1]);
                  const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
                  const dateRel = getDateRelation(legDate);
                  const delayBadge = leg.liveStatus ? formatDelayBadge(leg.liveStatus.delayMinutes) : null;
                  const histDelay =
                    dateRel === "past"
                      ? extractHistoricalDelayForDate(leg.delayHistory, legDate, leg.to)
                      : extractHistoricalAverageDelay(leg.delayHistory, leg.to);

                  return (
                    <div className="leg-card" key={leg.id}>
                      <div className="leg-top">
                        <span className="leg-number">
                          {t.legLabel} {index + 1}
                        </span>
                        {legs.length > 1 && (
                          <button
                            className="remove-button"
                            onClick={() => setLegs((c) => c.filter((l) => l.id !== leg.id))}
                          >
                            {t.remove}
                          </button>
                        )}
                      </div>

                      <div className="leg-fields">
                        <label>
                          {t.trainNameNumber}
                          <div style={{ position: "relative" }}>
                            <input
                              value={leg.train}
                              onChange={(e) => updateLeg(leg.id, "train", e.target.value)}
                              placeholder={t.trainPlaceholder}
                            />
                            {searchLoading[leg.id] && <small>{t.searchingTrains}</small>}
                            {searchErrors[leg.id] && (
                              <small style={{ color: "#b42318" }}>{searchErrors[leg.id]}</small>
                            )}
                            {searchResults[leg.id]?.length > 0 && (
                              <div className="dropdown-list">
                                {searchResults[leg.id].map((tr) => (
                                  <button
                                    type="button"
                                    key={tr.number}
                                    onClick={() => selectTrain(leg.id, tr)}
                                  >
                                    <strong>{tr.number}</strong> — {tr.name}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </label>

                        {index > 0 && (
                          <label>
                            {t.trainStartDate}
                            <input
                              type="date"
                              value={leg.journeyDate || journeyDate}
                              onChange={(e) => updateLeg(leg.id, "journeyDate", e.target.value)}
                            />
                            <small>{t.trainStartDateHelp}</small>
                          </label>
                        )}

                        {leg.trainNumber && (
                          <div style={{ gridColumn: "1 / -1" }}>
                            {leg.scheduleLoading && <small>{t.loadingSchedule}</small>}
                            {leg.scheduleError && (
                              <small style={{ color: "#b42318" }}>{leg.scheduleError}</small>
                            )}
                            {leg.schedule && (
                              <small style={{ color: "#247448" }}>
                                {t.scheduleLoaded}: {leg.schedule.stations.length} {t.stopsLabel}
                              </small>
                            )}

                            <div className="live-status-box">
                              <div className="live-status-header">
                                <span className="live-status-title">
                                  {dateRel === "future"
                                    ? t.historicalDelayTitle
                                    : dateRel === "past"
                                      ? t.completedJourneyTitle
                                      : dateRel === "tomorrow"
                                        ? `${t.liveStatusTitle} (${t.tomorrowLabel})`
                                        : t.liveStatusTitle}
                                </span>
                                {legDate && dateRel !== "future" && (
                                  <button
                                    type="button"
                                    className="refresh-status-btn"
                                    onClick={() => fetchLiveOrHistoryForLeg(leg, index, undefined, { force: true })}
                                    disabled={leg.liveStatusLoading}
                                  >
                                    {leg.liveStatusLoading ? t.checkingBtn : t.refreshBtn}
                                  </button>
                                )}
                              </div>

                              {!legDate && <p className="live-status-meta">{t.noDateLiveMsg}</p>}

                              {legDate && dateRel === "future" && (
                                <p className="live-status-meta">
                                  {leg.delayHistoryLoading
                                    ? t.futureDelayLoading
                                    : histDelay !== null
                                      ? t.futureDelayWithHist
                                          .replace("{date}", legDate)
                                          .replace("{station}", leg.to || t.destinationFallback)
                                          .replace("{delay}", String(histDelay))
                                      : t.futureDelayNoHist.replace("{date}", legDate)}
                                </p>
                              )}

                              {legDate && dateRel !== "future" && leg.liveStatusLoading && (
                                <p className="live-status-meta">
                                  {t.checkingBtn} ({legDate})
                                </p>
                              )}

                              {legDate && dateRel !== "future" && leg.liveStatusError && (
                                <p className="live-status-error">{leg.liveStatusError}</p>
                              )}

                              {legDate && dateRel !== "future" && leg.liveStatus && (
                                <div className="live-status-grid">
                                  <div>
                                    <span className="live-label">{t.statusLabel}</span>
                                    <strong>{leg.liveStatus.runningStatus || t.delayUnavailable}</strong>
                                  </div>
                                  <div>
                                    <span className="live-label">{t.currentStationLabel}</span>
                                    <strong>{leg.liveStatus.currentStation || "—"}</strong>
                                  </div>
                                  <div>
                                    <span className="live-label">{t.delayLabel}</span>
                                    <span className={`delay-badge ${delayBadge.tone}`}>
                                      {delayBadge.label}
                                    </span>
                                  </div>
                                  <div>
                                    <span className="live-label">{t.lastUpdatedLabel}</span>
                                    <strong>{leg.liveStatus.lastUpdated || "—"}</strong>
                                  </div>
                                  {(() => {
                                    const pf =
                                      leg.liveStatus?.platform ||
                                      getStationInfo(leg, leg.to)?.platform ||
                                      getStationInfo(leg, leg.from)?.platform ||
                                      null;
                                    return pf ? (
                                      <div>
                                        <span className="live-label">PLATFORM</span>
                                        <strong>PF {pf}</strong>
                                      </div>
                                    ) : null;
                                  })()}
                                </div>
                              )}
                              {legDate && dateRel === "past" && leg.liveStatus?.isLiveMismatch && (
                                <p className="live-status-meta">
                                  {leg.delayHistoryLoading
                                    ? t.pastMismatchLoading
                                    : histDelay !== null
                                      ? t.pastMismatchWithHist
                                          .replace("{updated}", leg.liveStatus.lastUpdated || t.todayLabel)
                                          .replace("{date}", legDate)
                                          .replace("{station}", leg.to || t.destinationFallback)
                                          .replace("{delay}", String(histDelay))
                                      : t.pastMismatchNoHist
                                          .replace("{updated}", leg.liveStatus.lastUpdated || t.todayLabel)}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        {mismatchMessages.length > 0 && (
                          <div className="callout error" style={{ gridColumn: "1 / -1" }}>
                            <strong>{t.stationMismatchTitle}</strong>
                            {mismatchMessages.map((msg, msgIndex) => (
                              <p key={msgIndex}>{msg}</p>
                            ))}
                          </div>
                        )}

                        <label>
                          {t.boardingStation}
                          {leg.schedule ? (
                            <select
                              value={leg.from}
                              onChange={(e) => selectStation(leg.id, "from", e.target.value)}
                            >
                              <option value="">{t.selectBoarding}</option>
                              {leg.schedule.stations
                                .filter((s) =>
                                  index !== 0 || !sourceStation ? true : s.code === sourceStation.code
                                )
                                .map((s) => (
                                  <option key={s.code} value={s.code}>
                                    {s.name} ({s.code})
                                  </option>
                                ))}
                            </select>
                          ) : (
                            <input
                              value={leg.from}
                              onChange={(e) => updateLeg(leg.id, "from", e.target.value)}
                              placeholder={t.selectTrainFirst}
                            />
                          )}
                        </label>

                        <label>
                          {t.destinationStation}
                          {leg.schedule ? (
                            <select
                              value={leg.to}
                              onChange={(e) => selectStation(leg.id, "to", e.target.value)}
                            >
                              <option value="">{t.selectDestination}</option>
                              {leg.schedule.stations
                                .filter((s, stationIndex) => {
                                  if (index === legs.length - 1 && destinationStation) {
                                    if (s.code !== destinationStation.code) return false;
                                  }
                                  if (!leg.from) return true;
                                  const boardingIndex = leg.schedule.stations.findIndex(
                                    (item) => item.code === leg.from
                                  );
                                  return stationIndex > boardingIndex;
                                })
                                .map((s) => (
                                  <option key={s.code} value={s.code}>
                                    {s.name} ({s.code})
                                  </option>
                                ))}
                            </select>
                          ) : (
                            <input
                              value={leg.to}
                              onChange={(e) => updateLeg(leg.id, "to", e.target.value)}
                              placeholder={t.selectTrainFirst}
                            />
                          )}
                        </label>

                        <label>
                          {t.expectedArrival}
                          <input
                            type="time"
                            value={leg.arrival}
                            onChange={(e) => updateLeg(leg.id, "arrival", e.target.value)}
                          />
                        </label>

                        {index < legs.length - 1 && (
                          <>
                            <label>
                              {t.nextDeparture}
                              <input
                                type="time"
                                value={legs[index + 1].departure}
                                onChange={(e) => updateLeg(legs[index + 1].id, "departure", e.target.value)}
                              />
                            </label>
                            <label>
                              {t.transferType}
                              <select
                                value={leg.transfer}
                                onChange={(e) => updateLeg(leg.id, "transfer", e.target.value)}
                              >
                                <option value="auto">{t.transferAuto}</option>
                                <option value="same">{t.transferSame}</option>
                                <option value="inter">{t.transferInter}</option>
                              </select>
                            </label>
                            <label>
                              {t.baseOverride}
                              <input
                                type="number"
                                min="0"
                                value={leg.transferTime}
                                onChange={(e) => updateLeg(leg.id, "transferTime", e.target.value)}
                                placeholder={t.baseOverridePlaceholder}
                              />
                            </label>

                            {transferNotice && (
                              <div className={`callout ${transferNotice.tone}`} style={{ gridColumn: "1 / -1" }}>
                                <strong>{transferNotice.title}</strong>
                                <p>{transferNotice.text}</p>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                className="add-button"
                onClick={() => setLegs((c) => [...c, makeEmptyLeg(Date.now())])}
              >
                {t.addTrain}
              </button>
              <button className="calculate-button" onClick={calculateRisk}>
                {t.analyseBtn} <span>→</span>
              </button>
              <button
                type="button"
                className="add-button"
                style={{ marginTop: "8px" }}
                onClick={saveCurrentJourney}
              >
                {t.saveJourneyBtn}
              </button>
            </section>

            {result && (
              <section className="results-section">
                <div className="section-heading">
                  <div>
                    <h2>{t.resultsTitle}</h2>
                    <p>{t.resultsSub}</p>
                  </div>
                  <span className={`risk-pill ${overallRisk.toLowerCase()}`}>
                    {t[overallRisk.toLowerCase()] || overallRisk}
                  </span>
                </div>

                <div className="callout warning" style={{ marginBottom: "12px" }}>
                  <strong>{t.availabilityTitle}:</strong>{" "}
                  {t.availabilityDisclaimer || AVAILABILITY_DISCLAIMER}
                  {typeof journeyReliability?.journeySuccessProb === "number" && (
                    <span style={{ marginLeft: "8px" }}>
                      · {t.chanceToMakeTrip}:{" "}
                      <strong>{Math.round(journeyReliability.journeySuccessProb * 100)}%</strong>
                    </span>
                  )}
                </div>

                {journeyReliability?.reasons?.length > 0 && (
                  <div className="callout info" style={{ marginBottom: "12px" }}>
                    <strong>{t.whyRiskyTitle}</strong>
                    <ul className="plain-breakdown">
                      {journeyReliability.reasons.slice(0, 3).map((reason, idx) => (
                        <li key={idx}>
                          {reason
                            .replace(/p80 station delay/gi, t.typicalDelay)
                            .replace(/worst transfer/gi, t.baseTransferLabel)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {result.map((item) => {
                  const barPct =
                    item.available > 0
                      ? Math.min(100, Math.max(4, Math.round((item.required / item.available) * 100)))
                      : 100;
                  const pInfo = toPassengerTrend(item.historyStats, t);
                  const cleanReasons = (item.confidence?.reasons || []).map((r) =>
                    r
                      .replace("Using HH:MM fallback times", t.approxTimesNote)
                      .replace("Platform numbers not reported", t.noPlatformNote)
                  );
                  const showAltButton =
                    item.risk !== "Safe" ||
                    (typeof item.connectionProb === "number" && item.connectionProb < 0.9) ||
                    item.remaining < 20;

                  return (
                    <div className="result-card" key={item.key || item.number}>
                      <div className="result-left">
                        <span className="eyebrow">
                          {t.connectionLabel} {item.number}
                          {item.dateRel === "past" && ` · ${t.pastReplayBadge}`}
                          {item.dateRel === "tomorrow" && ` · ${t.tomorrowLabel}`}
                          {item.dateRel === "future" && ` · ${t.futureEstimateBadge}`}
                        </span>

                        {item.sameTrain ? (
                          <>
                            <h3>{t.sameTrainTitle}</h3>
                            <p>{t.sameTrainDesc}</p>
                          </>
                        ) : (
                          <>
                            <h3>
                              {item.dateRel === "past"
                                ? `${t.wouldHaveBeen} ${t[item.risk.toLowerCase()] || item.risk} (${
                                    item.remaining >= 0
                                      ? `${item.remaining} ${t.minSpare}`
                                      : `${t.shortBy} ${Math.abs(item.remaining)} ${t.minLabel}`
                                  })`
                                : item.remaining >= 0
                                  ? `${t.youHave} ${item.remaining} ${t.minSpare}`
                                  : `${t.youAreShort} ${Math.abs(item.remaining)} ${t.minLabel}`}
                            </h3>

                            <p className="summary-sentence">
                              {item.available < 0
                                ? `${Math.abs(item.available)} ${t.minLateForNext}`
                                : `${item.available} ${t.minAvailable}`}{" "}
                              · {item.required} {t.minNeeded}.
                              {item.delayMode === "actual_past" &&
                                ` ${t.actualDelayOn} ${item.legDate}: ${item.delayMinutes} ${t.minLabel}.`}
                              {item.delayMode === "historical" &&
                                ` ${t.typicalDelay}: ~${item.delayMinutes} ${t.minLabel}.`}
                            </p>

                            {pInfo && (
                              <div
                                className="history-strip"
                                style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 14px", margin: "10px 0" }}
                              >
                                <span>
                                  {t.lateAtStop}: <strong>{pInfo.freqPct}%</strong>
                                </span>
                                <span>
                                  <strong>{pInfo.patternLabel}</strong>
                                </span>
                                <span>{pInfo.trendLabel}</span>
                                <DelaySparkline values={item.historyStats.chartSeries} />
                              </div>
                            )}

                            <div className="buffer-bar-track" aria-hidden="true">
                              <div
                                className={`buffer-bar-fill ${item.risk.toLowerCase()}`}
                                style={{ width: `${barPct}%` }}
                              />
                            </div>

                            <details className="calc-details">
                              <summary>{t.howCalculated}</summary>
                              <ul className="plain-breakdown">
                                <li>
                                  {t.baseTransferLabel}: <strong>{item.estimate.base} {t.minLabel}</strong>
                                </li>
                                <li>
                                  {t.walkingPace}: <strong>{item.estimate.walking} {t.minLabel}</strong>
                                </li>
                                <li>
                                  {t.luggage}: <strong>{item.estimate.luggage} {t.minLabel}</strong>
                                </li>
                                <li>
                                  {t.mobility}: <strong>{item.estimate.mobility} {t.minLabel}</strong>
                                </li>
                                <li>
                                  {t.crowd}: <strong>{item.estimate.crowd} {t.minLabel}</strong> ({item.estimate.crowdLabel})
                                </li>
                                <li>
                                  {t.safetyCushion}: <strong>{item.estimate.safetyBuffer} {t.minLabel}</strong>
                                </li>
                              </ul>
                            </details>

                            {showAltButton && (
                              <div style={{ marginTop: "10px" }}>
                                <button
                                  type="button"
                                  className="refresh-status-btn"
                                  onClick={() => findAlternativeTrains(item)}
                                  disabled={altLoading[item.number]}
                                >
                                  {altLoading[item.number] ? t.searchingTrains : t.findNextTrains}
                                </button>

                                {altErrors[item.number] && (
                                  <p className="live-status-error" style={{ marginTop: "6px" }}>
                                    {altErrors[item.number]}
                                  </p>
                                )}

                                {Array.isArray(altTrains[item.number]) && (
                                  <div style={{ marginTop: "8px" }}>
                                    {altTrains[item.number].length === 0 ? (
                                      <small>{t.noDirectAlts}</small>
                                    ) : (
                                      <ul className="plain-breakdown">
                                        {altTrains[item.number].map((alt) => (
                                          <li key={alt.trainNumber}>
                                            <strong>
                                              {alt.trainNumber} — {alt.trainName}
                                            </strong>
                                            {alt.departure ? ` · ${alt.departure}` : ""}
                                            {alt.arrival ? ` → ${alt.arrival}` : ""}{" "}
                                            <a
                                              href="https://www.irctc.co.in/nget/train-search"
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="irctc-link"
                                              onClick={() => {
                                                const legIdx = item.number - 1;
                                                const fromCode = legs[legIdx + 1]?.from || legs[legIdx]?.to || "";
                                                const toCode = legs[legIdx + 1]?.to || destinationStation?.code || "";
                                                const text = `${alt.trainNumber} (${fromCode} -> ${toCode})`;
                                                navigator.clipboard?.writeText(text);
                                                showToast(t.copiedIrctcTitle, t.copiedIrctcBody.replace("{text}", text), "info");
                                              }}
                                            >
                                              {t.bookOnIrctc} ↗
                                            </a>
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}

                        {cleanReasons.length > 0 && (
                          <p className="confidence-note">
                            {t.estimateNote}: {cleanReasons.join(" · ")}.
                          </p>
                        )}
                      </div>

                      <div className="result-right">
                        <span className={`risk-pill ${item.risk.toLowerCase()}`}>
                          {t[item.risk.toLowerCase()] || item.risk}
                        </span>
                        {typeof item.connectionProb === "number" && (
                          <span className="confidence-pill">
                            {Math.round(item.connectionProb * 100)}%{" "}
                            {item.isPastReplay
                              ? t.historicalOutcome || "historical outcome"
                              : t.onTimeChance}
                          </span>
                        )}
                        <span className={`confidence-pill ${item.confidence.level.toLowerCase()}`}>
                          {t[`conf${item.confidence.level}`] || item.confidence.level} {t.infoQuality}
                        </span>
                      </div>
                    </div>
                  );
                })}

                <div className="planner-card" style={{ marginTop: "12px" }}>
                  <ReliabilityInsights
                    journey={insightsJourney}
                    candidateRoutes={insightsCandidates}
                    destinationCode={destinationStation?.code || legs[legs.length - 1]?.to || ""}
                    translations={t}
                  />
                </div>
              </section>
            )}
          </>
        )}

        <footer>{t.footerText}</footer>
      </main>

      {toast && (
        <div className={`toast-popup toast-${toast.type}`}>
          <strong>{toast.title}</strong>
          <p>{toast.message}</p>
        </div>
      )}
    </div>
  );
}

export default App;