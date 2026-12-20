const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");

const REGION = process.env.AWS_REGION || "us-east-1";
const DDB_ENDPOINT = process.env.DYNAMODB_ENDPOINT;
const SNS_ENDPOINT = process.env.SNS_ENDPOINT;

const LOKO_API_BASE = process.env.LOKO_API_BASE || "";
const LOKO_API_KEY = process.env.LOKO_API_KEY || "";

async function fetchFreshLegDelay(leg, timeoutMs = 3500) {
  const trainNumber = leg?.trainNumber || leg?.train || leg?.number;
  if (!LOKO_API_BASE || !trainNumber) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `${LOKO_API_BASE.replace(/\/+$/, "")}/api/train/live-status`;
    const headers = { "Content-Type": "application/json" };
    if (LOKO_API_KEY) headers["x-api-key"] = LOKO_API_KEY;

    const res = await fetch(url, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        trainNumber: String(trainNumber),
        stationCode: leg?.to || leg?.stationCode || undefined
      })
    });
    if (!res.ok) return null;

    const data = await res.json();
    const delay = Number(data?.delayMinutes ?? data?.delay ?? NaN);
    if (!Number.isFinite(delay)) return null;

    return {
      delayMinutes: delay,
      updatedAt: data?.updatedAt || data?.lastUpdatedISO || new Date().toISOString()
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const clientConfig = (endpoint) =>
  endpoint
    ? {
        region: REGION,
        endpoint,
        credentials: {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test"
        }
      }
    : { region: REGION };

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient(clientConfig(DDB_ENDPOINT)));
const sns = new SNSClient(clientConfig(SNS_ENDPOINT));

const STALE_THRESHOLD_MINS = 15;
const HYSTERESIS_ENTER_CRITICAL = 0.45;
const HYSTERESIS_EXIT_CRITICAL = 0.65;
const WATCH_THRESHOLD = 0.72;
const PROB_DROP_REALERT_DELTA = 0.2;
const DELAY_JUMP_REALERT_MINS = 15;

const IST_TIME_ZONE = "Asia/Kolkata";

function getIstDateString(now = new Date()) {
  const dateObj = typeof now === "number" ? new Date(now) : now;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(dateObj);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function getIstClockParts(now = new Date()) {
  const dateObj = typeof now === "number" ? new Date(now) : now;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: IST_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(dateObj);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    hour: Number(map.hour),
    minute: Number(map.minute)
  };
}

function minutesUntilArrival(arrivalTimeStr, now = new Date()) {
  if (!arrivalTimeStr) return 60;
  const [h, m] = String(arrivalTimeStr).split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 60;

  const { hour: nowH, minute: nowM } = getIstClockParts(now);
  const nowMinutesOfDay = nowH * 60 + nowM;
  const targetMinutesOfDay = h * 60 + m;

  let diff = targetMinutesOfDay - nowMinutesOfDay;
  if (diff < -720) diff += 1440; // handle overnight trains across midnight
  return diff;
}

function getStalenessFactor(ageMins) {
  if (ageMins > 30) return 1.45;
  if (ageMins > STALE_THRESHOLD_MINS) return 1.25;
  if (ageMins > 5) return 1.1;
  return 1.0;
}

function estimateConnectionProb(journey, effectiveDelayMins, transferP80Mins, isStale = false, dataAgeMins = 0) {
  const scheduledBuffer = Number(journey.scheduledBufferMins ?? 25);
  const baselineDelay = Number(journey.delayMinutes ?? 0) || 0;
  const delayDelta = Math.max(0, effectiveDelayMins - baselineDelay);

  if (typeof journey.connectionProb === "number" && Number.isFinite(journey.connectionProb)) {
    const baseProb = Math.max(0.01, Math.min(0.99, journey.connectionProb));
    const stalenessPenalty = isStale ? Math.min(0.35, 0.08 + dataAgeMins * 0.005) : 0;
    const delayPenalty = Math.min(0.45, delayDelta * 0.015);
    return Math.max(0.01, Math.min(0.99, baseProb - stalenessPenalty - delayPenalty));
  }

  const slack = scheduledBuffer - effectiveDelayMins - transferP80Mins;
  return Math.max(0.05, Math.min(0.98, 0.5 + slack / 40));
}

function evaluateAlertPolicy(journey, nowMs = Date.now()) {
  const now = new Date(nowMs);
  const firstLeg = Array.isArray(journey.legs) ? journey.legs[0] : null;
  const minsLeft =
    typeof journey.minutesToArrival === "number" && Number.isFinite(journey.minutesToArrival)
      ? journey.minutesToArrival
      : minutesUntilArrival(firstLeg?.arrival, now);

  const lastUpdateSource =
    journey.lastLiveUpdateAt || journey.lastUpdatedISO || journey.updatedAt || journey.lastCheckedAt;
  const parsedUpdateMs = lastUpdateSource ? Date.parse(lastUpdateSource) : NaN;
  const missingTimestamp = !Number.isFinite(parsedUpdateMs);
  const effectiveUpdateMs = missingTimestamp ? nowMs - (STALE_THRESHOLD_MINS + 5) * 60000 : parsedUpdateMs;

  const dataAgeMins = Math.max(0, Math.round((nowMs - effectiveUpdateMs) / 60000));
  const isStale = missingTimestamp || dataAgeMins > STALE_THRESHOLD_MINS;

  const telemetryConfidence = missingTimestamp
    ? "MISSING"
    : dataAgeMins > 30
      ? "STALE"
      : isStale
        ? "DEGRADED"
        : "HIGH";

  const baseDelay = Number(journey.delayMinutes ?? firstLeg?.liveStatus?.delayMinutes ?? 0) || 0;
  const stalenessFactor = missingTimestamp ? 1.35 : getStalenessFactor(dataAgeMins);
  const effectiveDelayMins = Math.round(baseDelay * stalenessFactor);

  const transferP80Mins = Number(journey.transferP80Mins ?? 20);
  const transferP90Mins = Number(journey.transferP90Mins ?? 28);
  const rawPMake = estimateConnectionProb(
    journey,
    effectiveDelayMins,
    transferP80Mins,
    isStale,
    dataAgeMins
  );
  const pMake = Number(rawPMake.toFixed(2));

  const prevState = journey.alertState || (journey.overallRisk === "Critical" ? "CRITICAL" : "SAFE");
  const prevPMake =
    typeof journey.lastAlertedPMake === "number" && Number.isFinite(journey.lastAlertedPMake)
      ? journey.lastAlertedPMake
      : 1;
  const prevDelay =
    typeof journey.lastAlertedDelayMins === "number" && Number.isFinite(journey.lastAlertedDelayMins)
      ? journey.lastAlertedDelayMins
      : 0;

  // Hysteresis state machine avoids flapping between CRITICAL and WATCH/SAFE
  let nextState = prevState;
  if (pMake < HYSTERESIS_ENTER_CRITICAL) {
    nextState = "CRITICAL";
  } else if (prevState === "CRITICAL" && pMake < HYSTERESIS_EXIT_CRITICAL) {
    nextState = "CRITICAL";
  } else if (pMake < WATCH_THRESHOLD) {
    nextState = "WATCH";
  } else {
    nextState = "SAFE";
  }

  const pointOfNoReturn = minsLeft <= transferP90Mins;
  const materialDelta =
    prevPMake - pMake >= PROB_DROP_REALERT_DELTA ||
    effectiveDelayMins - prevDelay >= DELAY_JUMP_REALERT_MINS ||
    (prevState !== nextState && nextState !== "SAFE");

  // Adaptive polling cadence: tighten when close to arrival or when telemetry is stale
  let intervalMins = 10;
  if (minsLeft <= 12) intervalMins = 2;
  else if (minsLeft <= 30) intervalMins = 5;
  if (isStale) intervalMins = Math.min(intervalMins, 3);

  let tier = "QUIET_DIGEST";
  let shouldAlert = false;

  // Separate "stale-driven uncertainty" from confirmed/actionable missed-connection interrupts
  const staleDrivenCritical = nextState === "CRITICAL" && isStale && !pointOfNoReturn && prevState === "SAFE";

  if (staleDrivenCritical) {
    tier = "SOFT_HEADS_UP";
    shouldAlert = journey.lastStaleAlertState !== nextState;
  } else if (nextState === "CRITICAL" && (prevState !== "CRITICAL" || materialDelta || pointOfNoReturn)) {
    tier = "INTERRUPT";
    shouldAlert = true;
  } else if (isStale && nextState !== "SAFE" && journey.lastStaleAlertState !== nextState) {
    tier = "SOFT_HEADS_UP";
    shouldAlert = true;
  } else if (nextState === "SAFE" && !journey.safeAlertSent && minsLeft <= 12) {
    tier = "QUIET_DIGEST";
    shouldAlert = true;
  }

  return {
    minsLeft,
    dataAgeMins,
    missingTimestamp,
    isStale,
    telemetryConfidence,
    stalenessFactor,
    effectiveDelayMins,
    pMake,
    prevState,
    nextState,
    pointOfNoReturn,
    intervalMins,
    tier,
    shouldAlert
  };
}

exports.handler = async () => {
  const tableName = process.env.JOURNEYS_TABLE || "FogModeJourneys";
  const topicArn = process.env.ALERTS_TOPIC_ARN;
  const nowMs = Date.now();
  const today = getIstDateString(nowMs);

  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: tableName }));
  let checked = 0;
  let alerted = 0;
  const decisions = [];

  for (const journey of Items) {
    if (journey.date !== today) continue;
    if (journey.alertsActive === false || journey.completed === true) continue;

    // Cheap pre-check using stored interval first (avoids unnecessary Loko calls)
    const storedIntervalMins = Number(journey.nextPollIntervalMins ?? 10) || 10;
    const lastCheckedMs = journey.lastCheckedAt ? Date.parse(journey.lastCheckedAt) : 0;
    if (lastCheckedMs && nowMs - lastCheckedMs < storedIntervalMins * 60 * 1000) {
      continue;
    }

    let candidateJourney = journey;
    const firstLeg = Array.isArray(journey.legs) ? journey.legs[0] : null;
    const refreshed = await fetchFreshLegDelay(firstLeg);
    if (refreshed) {
      candidateJourney = {
        ...journey,
        delayMinutes: refreshed.delayMinutes,
        lastLiveUpdateAt: refreshed.updatedAt
      };
    }

    const policy = evaluateAlertPolicy(candidateJourney, nowMs);
    if (lastCheckedMs && nowMs - lastCheckedMs < policy.intervalMins * 60 * 1000) {
      continue;
    }

    checked++;

    let published = false;

    if (policy.shouldAlert && topicArn) {
      const notificationIntent =
        policy.tier === "INTERRUPT"
          ? policy.isStale
            ? "STALE_CRITICAL_INTERRUPT"
            : "CONFIRMED_MISS_INTERRUPT"
          : policy.tier === "SOFT_HEADS_UP"
            ? "STALE_DATA_HEADS_UP"
            : "REASSURANCE_DIGEST";

      const subject =
        notificationIntent === "CONFIRMED_MISS_INTERRUPT"
          ? `Fog Mode Alert: Connection at Risk (${Math.round(policy.pMake * 100)}% make, ${policy.minsLeft}m left)`
          : notificationIntent === "STALE_CRITICAL_INTERRUPT"
            ? `Fog Mode Urgent Heads-Up (Stale Data): Wider Buffer Triggered (${policy.dataAgeMins}m old)`
            : policy.tier === "SOFT_HEADS_UP"
              ? `Fog Mode Heads-Up (Not Confirmed): Stale Telemetry (${policy.dataAgeMins}m old)`
              : `Fog Mode Update: Connection ${policy.nextState}`;

      const payload = {
        journeyId: journey.journeyId,
        title: journey.title,
        date: journey.date,
        tier: policy.tier,
        alertState: policy.nextState,
        connectionSuccessProb: policy.pMake,
        effectiveDelayMins: policy.effectiveDelayMins,
        minsLeft: policy.minsLeft,
        pointOfNoReturn: policy.pointOfNoReturn,
        staleTelemetry: policy.isStale,
        missingTimestamp: policy.missingTimestamp,
        telemetryConfidence: policy.telemetryConfidence,
        stalenessFactor: policy.stalenessFactor,
        dataAgeMins: policy.dataAgeMins,
        nextPollIntervalMins: policy.intervalMins,
        disclaimer: "Schedule/reliability estimate only — live berth & seat availability not confirmed."
      };

      await sns.send(
        new PublishCommand({
          TopicArn: topicArn,
          Subject: subject,
          Message: JSON.stringify(payload)
        })
      );
      published = true;
      alerted++;
    }

    const nextSafeAlertSent =
      policy.nextState === "SAFE" && published ? true : Boolean(journey.safeAlertSent);

    await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { journeyId: journey.journeyId },
        UpdateExpression:
          "SET lastCheckedAt = :now, alertState = :state, safeAlertSent = :safeSent, nextPollIntervalMins = :interval, lastAlertedPMake = :pMake, lastAlertedDelayMins = :delay, lastStaleAlertState = :staleState",
        ExpressionAttributeValues: {
          ":now": new Date(nowMs).toISOString(),
          ":state": policy.nextState,
          ":safeSent": nextSafeAlertSent,
          ":interval": policy.intervalMins,
          ":pMake": published ? policy.pMake : journey.lastAlertedPMake ?? null,
          ":delay": published ? policy.effectiveDelayMins : journey.lastAlertedDelayMins ?? null,
          ":staleState":
            published && policy.tier === "SOFT_HEADS_UP"
              ? policy.nextState
              : journey.lastStaleAlertState ?? null
        }
      })
    );

    decisions.push({
      journeyId: journey.journeyId,
      tier: policy.tier,
      state: policy.nextState,
      pMake: Number(policy.pMake.toFixed(2)),
      isStale: policy.isStale,
      pointOfNoReturn: policy.pointOfNoReturn,
      intervalMins: policy.intervalMins,
      alerted: published
    });
  }

  return {
    statusCode: 200,
    checked,
    alerted,
    decisions
  };
};

module.exports.evaluateAlertPolicy = evaluateAlertPolicy;
module.exports.minutesUntilArrival = minutesUntilArrival;