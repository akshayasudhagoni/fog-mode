import { useState, useEffect } from "react";
import "./index.css";
import { LANGUAGE_OPTIONS, TRANSLATIONS } from "./i18n";

const API_BASE_URL = "http://localhost:5000";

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
  const today = parseISODateOnly(getTodayDateString()).getTime();
  const target = parseISODateOnly(dateStr)?.getTime();
  if (!target) return "unknown";
  const diffDays = Math.round((target - today) / 86400000);
  if (diffDays < 0) return "past";
  if (diffDays > 1) return "future";
  return "active";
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
  if (Array.isArray(delayData.history) && delayData.history.length > 0) {
    const numeric = delayData.history
      .map((item) => item?.delay ?? item?.delay_min ?? item?.avg_delay)
      .filter((v) => typeof v === "number" && Number.isFinite(v));
    if (numeric.length > 0) {
      return Math.max(0, Math.round(numeric.reduce((a, b) => a + b, 0) / numeric.length));
    }
  }
  return null;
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

  // Check DynamoDB holidays first (supports 2026, 2027+)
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

  // Fallback to static 2026 calendar if DynamoDB list is empty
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
  // Tier-1 Metros
  "SC", "HYB", "KCG", "CHZ",                      // Hyderabad
  "NDLS", "DLI", "NZM", "ANVT",                   // Delhi
  "CSMT", "BCT", "MMCT", "LTT", "BDTS", "DR",     // Mumbai
  "SBC", "YPR", "SMVB", "KJM",                    // Bengaluru
  "MAS", "MS", "TBM",                             // Chennai
  "HWH", "SDAH", "KOAA", "SHM",                   // Kolkata
  // Major Growing Hubs (incl. Vizag & Vijayawada)
  "VSKP", "DVD", "SCM",                           // Visakhapatnam & Duvvada
  "BZA",                                          // Vijayawada
  "PUNE", "ADI", "JP", "LKO", "PNBE", "CNB"       // Pune, Ahmedabad, Jaipur, Lucknow, Patna, Kanpur
]);

function getHaversineKm(lat1, lon1, lat2, lon2) {
  const nLat1 = Number(lat1), nLon1 = Number(lon1);
  const nLat2 = Number(lat2), nLon2 = Number(lon2);
  if (![nLat1, nLon1, nLat2, nLon2].every((v) => Number.isFinite(v) && v !== 0)) {
    return null;
  }
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371; // Earth radius in km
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

  // Morning (08:00–10:59) & Evening (17:00–20:59) peak hours
  const isPeak = (hour >= 8 && hour < 11) || (hour >= 17 && hour < 21);
  // Late night (23:00–05:59)
  const isLateNight = hour >= 23 || hour < 6;

  if (isPeak) {
    return {
      minPerKm: isHighTrafficCity ? 5.5 : 4.0, // ~11 km/h in peak rush
      label: isHighTrafficCity ? "Heavy city rush hour" : "Peak hour traffic"
    };
  }
  if (isLateNight) {
    return {
      minPerKm: 2.0, // ~30 km/h clear roads
      label: "Light late-night traffic"
    };
  }
  return {
    minPerKm: isHighTrafficCity ? 3.5 : 2.8, // ~17 km/h daytime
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
      reason: `Default inter-station estimate (${traffic.label}; coordinates unavailable)`
    };
  }

  // Road distance is typically ~1.35x straight-line distance in Indian cities
  const roadKm = Math.round(straightKm * 1.35 * 10) / 10;
  // Road travel time based on time-of-day traffic + 15 min exit/cab/entry buffer
  const minutes = Math.max(25, Math.round(roadKm * traffic.minPerKm + 15));

  return {
    minutes,
    distanceKm: roadKm,
    reason: `~${roadKm} km road estimate · ${traffic.label} (+15 min exit/entry buffer)`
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

  // Alternative trains state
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
      showToast("Alerts paused", "Fog Mode won't send live browser notifications.", "info");
      return;
    }
    if (typeof window === "undefined" || !("Notification" in window)) {
      alert("Your browser does not support desktop notifications.");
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

    // Sync to DynamoDB (LocalStack)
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
    setAltTrains({});
    setActivePage("planner");
  }

  function deleteSavedJourney(id) {
    const targetId = String(id);
    const next = savedJourneys.filter((j) => String(j.journeyId ?? j.id) !== targetId);
    setSavedJourneys(next);
    localStorage.setItem("fogmode_saved_journeys", JSON.stringify(next));

    // Sync delete to DynamoDB (LocalStack)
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
  setAltTrains({});
  showToast("Demo Journey Loaded", "Secunderabad → Vijayawada → Visakhapatnam (45 min delay simulated).", "info");
}

  async function findAlternativeTrains(connectionItem) {
    const legIdx = connectionItem.number - 1;
    const fromCode = legs[legIdx + 1]?.from || legs[legIdx]?.to;
    const toCode = legs[legIdx + 1]?.to || destinationStation?.code;
    const excludeTrain = legs[legIdx + 1]?.trainNumber || "";

    if (!fromCode || !toCode) return;

    // Earliest safe departure from transfer math
    const arrMin = getMinutes(legs[legIdx]?.arrival);
    const earliestSafe =
      arrMin !== null
        ? (arrMin + (connectionItem.delayMinutes || 0) + (connectionItem.required || 0)) % 1440
        : null;

    // Also strictly after the risky Leg 2 train's scheduled departure
    const leg2DepMin = getMinutes(legs[legIdx + 1]?.departure);
    const minDepAfterLeg2 = leg2DepMin !== null ? (leg2DepMin + 1) % 1440 : null;

    let minMinutes = null;
    if (earliestSafe !== null && minDepAfterLeg2 !== null) {
      minMinutes = Math.max(earliestSafe, minDepAfterLeg2);
    } else {
      minMinutes = earliestSafe ?? minDepAfterLeg2;
    }

    let afterTime = "";
    if (minMinutes !== null) {
      const h = String(Math.floor(minMinutes / 60)).padStart(2, "0");
      const m = String(minMinutes % 60).padStart(2, "0");
      afterTime = `${h}:${m}`;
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
      if (!res.ok) throw new Error(data.error || "Could not load alternatives.");
      setAltTrains((c) => ({ ...c, [connectionItem.number]: data.trains || [] }));
    } catch (err) {
      setAltErrors((c) => ({ ...c, [connectionItem.number]: err.message }));
    } finally {
      setAltLoading((c) => ({ ...c, [connectionItem.number]: false }));
    }
  }

  // Search railway stations for overall journey endpoints.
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
          if (!res.ok) throw new Error("Unable to search stations.");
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
  }, [source, destination, sourceStation, destinationStation]);

  // Load saved journeys from DynamoDB (LocalStack) on mount.
  useEffect(() => {
    fetch(`${API_BASE_URL}/api/journeys`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.journeys)) {
          setSavedJourneys(data.journeys);
        }
      })
      .catch(() => {
        // Silently fall back to existing localStorage state
      });
  }, []);

  // Load holidays from DynamoDB (LocalStack) on mount.
  useEffect(() => {
    fetch(`${API_BASE_URL}/api/holidays`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data.holidays) && data.holidays.length > 0) {
          setDbHolidays(data.holidays);
        }
      })
      .catch(() => {
        // Silently fall back to FESTIVAL_CALENDAR_2026
      });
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
    setAltTrains({});
  }

  function updateProfile(field, value) {
    setPassengerProfile((c) => ({ ...c, [field]: value }));
    setResult(null);
  }

  // Search trains whenever train input changes.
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
          if (!res.ok) throw new Error("Unable to search trains.");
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
  }, [searchSignature]);

  // Retrieve schedules for selected trains.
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
          if (!r.ok) throw new Error(d.error || "Unable to retrieve schedule.");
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
  }, [scheduleSignature]);

  // Fetch live status (active/past) or delay history (future).
  async function fetchLiveOrHistoryForLeg(leg, index, signal) {
    const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
    if (!leg.trainNumber || !legDate) return;
    const dateRel = getDateRelation(legDate);

    if (dateRel === "future") {
      setLegs((c) =>
        c.map((i) =>
          i.id === leg.id ? { ...i, liveStatus: null, liveStatusError: "", delayHistoryLoading: true } : i
        )
      );
      try {
        const res = await fetch(`${API_BASE_URL}/api/train/delay-history`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ train_number: leg.trainNumber, train_no: leg.trainNumber }),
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
      if (!res.ok) throw new Error(data.error || "Unable to retrieve live status.");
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
    ...legs.map((l, i) => `${l.id}:${l.trainNumber}:${i === 0 ? journeyDate : l.journeyDate || journeyDate}`)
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
    return () => controllers.forEach((c) => c.abort());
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
            `This train (${leg.trainNumber}) does not stop at your selected starting station ${sourceStation.name} (${sourceStation.code}). Choose a different train or update your starting station.`
          );
        }
      }
      if (index === legs.length - 1 && destinationStation) {
        if (!stations.some((s) => s.code === destinationStation.code)) {
          messages.push(
            `This train (${leg.trainNumber}) does not stop at your selected destination station ${destinationStation.name} (${destinationStation.code}). Choose a different train or update your destination station.`
          );
        }
      }
      if (leg.from && leg.to) {
        const boardingIndex = stations.findIndex((s) => s.code === leg.from);
        const destinationIndex = stations.findIndex((s) => s.code === leg.to);
        if (boardingIndex >= 0 && destinationIndex >= 0 && destinationIndex <= boardingIndex) {
          messages.push(
            "Incompatible stations: the destination station must come after the boarding station on this train's route."
          );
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
        title: "Inter-station transfer required",
        text:
          detectedType === "inter"
            ? `Your train arrives at ${fromLabel}, but your next train departs from ${toLabel}. Allow extra travel time between stations.`
            : `Manually marked as an inter-station transfer (stations match: ${fromLabel}).`
      };
    }

    return {
      tone: "info",
      title: "Same-station transfer",
      text: isOverridden
        ? `Manually marked as a same-station transfer, although ${fromLabel} and ${toLabel} are different stations.`
        : `Both trains connect at ${fromLabel}. Allow time for platform navigation and waiting.`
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
      return { minutes: manual, reason: "Your manual override", platformConfirmed: false };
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
        // Worst-case platform gap (e.g., 5 -> "6;7" uses 5 -> 7 = 2 platforms apart)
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

  function calculateRisk() {
    if (legs.length < 2) {
      alert("Add at least two train legs to check a connection.");
      return;
    }
    if (!sourceStation || !destinationStation) {
      alert("Please search for and select the exact starting and destination railway stations.");
      return;
    }
    if (!legs[0].from || legs[0].from !== sourceStation.code) {
      alert(`The first train must board at ${sourceStation.name} (${sourceStation.code}).`);
      return;
    }
    const lastLeg = legs[legs.length - 1];
    if (!lastLeg.to || lastLeg.to !== destinationStation.code) {
      alert(`The last train must reach ${destinationStation.name} (${destinationStation.code}).`);
      return;
    }

    const connections = [];

    for (let i = 0; i < legs.length - 1; i++) {
      const current = legs[i];
      const next = legs[i + 1];
      const sameTrain = isSameTrain(current, next);
      const legDate = i === 0 ? journeyDate : current.journeyDate || journeyDate;
      const dateRel = getDateRelation(legDate);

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
      } else if (liveDelay !== null) {
        delayMode = dateRel === "past" ? "actual_past" : "live";
        delayMinutes = liveDelay;
      }

      const hasExact = Boolean(current.arrivalDateTime && next.departureDateTime);
      let available;

      if (hasExact) {
        const arrMs =
          new Date(current.arrivalDateTime).getTime() +
          (!sameTrain && delayMode !== "none" ? delayMinutes * 60000 : 0);
        available = Math.round((new Date(next.departureDateTime).getTime() - arrMs) / 60000);
      } else {
        const a = getMinutes(current.arrival);
        const d = getMinutes(next.departure);
        if (a === null || d === null) {
          alert(`Please select stations or enter times for connection ${i + 1}.`);
          return;
        }
        available = d - (a + (!sameTrain && delayMode !== "none" ? delayMinutes : 0));
        if (available < -720) available += 1440;
      }

      if (sameTrain) {
        connections.push({
          number: i + 1,
          sameTrain: true,
          risk: "Safe",
          available: Math.max(0, available),
          required: 0,
          remaining: Math.max(0, available),
          confidence: { score: 98, level: "High", reasons: [] },
          dateRel,
          delayMode,
          delayMinutes: 0
        });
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
        estimate.base + estimate.walking + estimate.luggage + estimate.mobility + estimate.crowd + estimate.safetyBuffer
      );
      const remaining = available - required;
      const risk = remaining < 0 ? "Critical" : remaining < 15 ? "High" : remaining < 30 ? "Moderate" : "Safe";

      let score = 100;
      const reasons = [];
      if (delayMode === "historical") {
        score -= 30;
        reasons.push("Using typical historical delay (future date)");
      } else if (delayMode === "none") {
        score -= 35;
        reasons.push("No live or historical delay reported");
      }
      if (!hasExact) {
        score -= 20;
        reasons.push("Using HH:MM fallback times");
      }
      if (transferType === "inter") {
        score -= 10;
        reasons.push("Inter-station road time is estimated");
      } else if (!base.platformConfirmed) {
        score -= 5;
        reasons.push("Platform numbers not reported");
      }
      score = Math.max(15, score);

      connections.push({
        number: i + 1,
        sameTrain: false,
        available,
        required,
        remaining,
        transferType,
        risk,
        estimate,
        dateRel,
        delayMode,
        delayMinutes,
        dataSource: current.liveStatus?.fallbackSource || (delayMode === "historical" ? "1-year delay history" : null),
        legDate,
        trainNumber: current.trainNumber,
        confidence: { score, level: score < 50 ? "Low" : score < 80 ? "Moderate" : "High", reasons }
      });
    }

    setResult(connections);
    setAltTrains({});

    const worst = connections.some((c) => c.risk === "Critical")
      ? "Critical"
      : connections.some((c) => c.risk === "High")
      ? "High"
      : connections.some((c) => c.risk === "Moderate")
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

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">F</div>
          <div>
            <h2>Fog Mode</h2>
            <span>Journey Intelligence</span>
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
          <span>Loko API connected</span>
          <div className="aws-badge">
  <span>AWS Serverless</span>
  <small>API GW · Lambda · DynamoDB · EventBridge</small>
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
    Try Demo Journey
  </button>
</section>

            <section className="planner-card">
              <div className="route-fields">
                <label style={{ position: "relative" }}>
                  {t.from}
                  <input value={source} onChange={(e) => updateEndpoint("source", e.target.value)} />
                  {endpointSearchLoading.source && <small>Searching stations...</small>}
                  {endpointSearchErrors.source && (
                    <small style={{ color: "#b42318" }}>{endpointSearchErrors.source}</small>
                  )}
                  {sourceStation && (
                    <small style={{ color: "#247448" }}>
                      Selected: {sourceStation.name} ({sourceStation.code})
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
                  {endpointSearchLoading.destination && <small>Searching stations...</small>}
                  {endpointSearchErrors.destination && (
                    <small style={{ color: "#b42318" }}>{endpointSearchErrors.destination}</small>
                  )}
                  {destinationStation && (
                    <small style={{ color: "#247448" }}>
                      Selected: {destinationStation.name} ({destinationStation.code})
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
                <span className="leg-count">{SAFETY_BUFFER_MINUTES}M CUSHION</span>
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
                <span className="leg-count">{legs.length} LEGS</span>
              </div>

              <div className="legs-list">
                {legs.map((leg, index) => {
                  const mismatchMessages = getLegMismatchMessages(leg, index);
                  const transferNotice = getTransferNotice(leg, legs[index + 1]);
                  const legDate = index === 0 ? journeyDate : leg.journeyDate || journeyDate;
                  const dateRel = getDateRelation(legDate);
                  const delayBadge = leg.liveStatus ? formatDelayBadge(leg.liveStatus.delayMinutes) : null;
                  const histDelay = extractHistoricalAverageDelay(leg.delayHistory, leg.to);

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
                              placeholder="e.g. 12704 / 12728"
                            />
                            {searchLoading[leg.id] && <small>Searching trains...</small>}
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
                            {leg.scheduleLoading && <small>Loading train schedule...</small>}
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
                                    : t.liveStatusTitle}
                                </span>
                                {legDate && dateRel !== "future" && (
                                  <button
                                    type="button"
                                    className="refresh-status-btn"
                                    onClick={() => fetchLiveOrHistoryForLeg(leg, index)}
                                    disabled={leg.liveStatusLoading}
                                  >
                                    {leg.liveStatusLoading ? t.checkingBtn : t.refreshBtn}
                                  </button>
                                )}
                              </div>

                              {!legDate && (
                                <p className="live-status-meta">
                                  Select a journey start date to check live running status.
                                </p>
                              )}

                              {legDate && dateRel === "future" && (
                                <p className="live-status-meta">
                                  {leg.delayHistoryLoading
                                    ? "Loading typical historical delay..."
                                    : histDelay !== null
                                    ? `Live tracking hasn't started for ${legDate}. Using typical historical delay (~${histDelay} min). Check back on your travel day for live updates.`
                                    : `Live tracking hasn't started for ${legDate}. Using scheduled times as a planning estimate.`}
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
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {mismatchMessages.length > 0 && (
                          <div className="callout error" style={{ gridColumn: "1 / -1" }}>
                            <strong>Station mismatch</strong>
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

                {result.map((item) => {
                  const barPct =
                    item.available > 0
                      ? Math.min(100, Math.round((item.required / item.available) * 100))
                      : 100;

                  return (
                    <div className="result-card" key={item.number}>
                      <div className="result-left">
                        <span className="eyebrow">
                          CONNECTION {item.number}
                          {item.dateRel === "past" && ` · ${t.pastReplayBadge}`}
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
                                ? `Would have been ${t[item.risk.toLowerCase()] || item.risk} (${
                                    item.remaining >= 0
                                      ? `${item.remaining} min to spare`
                                      : `short by ${Math.abs(item.remaining)} min`
                                  })`
                                : item.remaining >= 0
                                ? `You have ${item.remaining} min to spare`
                                : `You are short by ${Math.abs(item.remaining)} min`}
                            </h3>
                            <p className="summary-sentence">
                              {item.available} min available · {item.required} min needed.
                              {item.delayMode === "actual_past" &&
                                ` Actual delay on ${item.legDate}: ${item.delayMinutes} min (Train ${item.trainNumber}).`}
                              {item.delayMode === "historical" &&
                                ` Typical historical delay: ~${item.delayMinutes} min.`}
                            </p>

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
                                  Base transfer: <strong>{item.estimate.base} min</strong> ({item.estimate.baseReason})
                                </li>
                                <li>
                                  Walking pace: <strong>{item.estimate.walking} min</strong>
                                </li>
                                <li>
                                  Luggage: <strong>{item.estimate.luggage} min</strong>
                                </li>
                                <li>
                                  Mobility: <strong>{item.estimate.mobility} min</strong>
                                </li>
                                <li>
                                  Crowd estimate: <strong>{item.estimate.crowd} min</strong> ({item.estimate.crowdLabel})
                                </li>
                                <li>
                                  Safety cushion: <strong>{item.estimate.safetyBuffer} min</strong>
                                </li>
                                {item.dataSource && (
                                  <li>
                                    Delay source: <strong>{item.dataSource}</strong>
                                  </li>
                                )}
                              </ul>
                            </details>

                            {item.risk !== "Safe" && (
                              <div style={{ marginTop: "10px" }}>
                                <button
                                  type="button"
                                  className="refresh-status-btn"
                                  onClick={() => findAlternativeTrains(item)}
                                  disabled={altLoading[item.number]}
                                >
                                  {altLoading[item.number] ? "Searching..." : "Find next available trains"}
                                </button>

                                {altErrors[item.number] && (
                                  <p className="live-status-error" style={{ marginTop: "6px" }}>
                                    {altErrors[item.number]}
                                  </p>
                                )}

                                {Array.isArray(altTrains[item.number]) && (
                                  <div style={{ marginTop: "8px" }}>
                                    {altTrains[item.number].length === 0 ? (
                                      <small>No later trains found in the next 8 hours on this route.</small>
                                    ) : (
                                      <ul className="plain-breakdown">
                                        {altTrains[item.number].map((alt) => (
                                          <li key={alt.trainNumber}>
                                            <strong>
                                              {alt.trainNumber} — {alt.trainName}
                                            </strong>
                                            {alt.departure ? ` · Departs ${alt.departure}` : ""}
                                            {alt.arrival ? ` → Arrives ${alt.arrival}` : ""}
                                            {alt.platform ? ` (PF ${alt.platform})` : ""}
                                            {" "}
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
    showToast("Copied for IRCTC", `${text} copied — paste it on IRCTC.`, "info");
  }}
>
  Book on IRCTC ↗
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

                        {item.confidence.reasons.length > 0 && (
                          <p className="confidence-note">
                            Data note: {item.confidence.reasons.join("; ")}.
                          </p>
                        )}
                      </div>

                      <div className="result-right">
                        <span className={`risk-pill ${item.risk.toLowerCase()}`}>
                          {t[item.risk.toLowerCase()] || item.risk}
                        </span>
                        <span className={`confidence-pill ${item.confidence.level.toLowerCase()}`}>
                          {item.confidence.level} {t.confidence} ({item.confidence.score}%)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </>
        )}

        <footer>FOG MODE · Smarter journeys, fewer surprises.</footer>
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