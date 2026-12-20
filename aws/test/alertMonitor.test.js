const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateAlertPolicy, minutesUntilArrival } = require("../src/alertMonitor");

test("minutesUntilArrival handles overnight rollovers past midnight", () => {
  const now = new Date(2026, 11, 19, 23, 45, 0);
  assert.equal(minutesUntilArrival("00:15", now), 30);
});

test("evaluateAlertPolicy flags missing timestamp as MISSING / stale and softens outside pointOfNoReturn", () => {
  const nowMs = Date.parse("2026-12-19T16:00:00.000Z");
  const soft = evaluateAlertPolicy(
    {
      journeyId: "j-missing-ts-soft",
      minutesToArrival: 45,
      delayMinutes: 35,
      scheduledBufferMins: 20,
      transferP80Mins: 20,
      transferP90Mins: 28,
      alertState: "SAFE",
      legs: [{ arrival: "16:45" }]
    },
    nowMs
  );

  assert.equal(soft.missingTimestamp, true);
  assert.equal(soft.isStale, true);
  assert.equal(soft.telemetryConfidence, "MISSING");
  assert.equal(soft.nextState, "CRITICAL");
  assert.equal(soft.pointOfNoReturn, false);
  assert.equal(soft.tier, "SOFT_HEADS_UP");

  const interrupt = evaluateAlertPolicy(
    {
      journeyId: "j-missing-ts-pnr",
      minutesToArrival: 10,
      delayMinutes: 35,
      scheduledBufferMins: 20,
      transferP80Mins: 20,
      transferP90Mins: 28,
      alertState: "SAFE",
      legs: [{ arrival: "16:10" }]
    },
    nowMs
  );

  assert.equal(interrupt.pointOfNoReturn, true);
  assert.equal(interrupt.tier, "INTERRUPT");
});

test("evaluateAlertPolicy applies hysteresis exit threshold for CRITICAL", () => {
  const nowMs = Date.parse("2026-12-19T16:00:00.000Z");
  const freshIso = new Date(nowMs - 2 * 60 * 1000).toISOString();

  const stayCritical = evaluateAlertPolicy(
    {
      journeyId: "j-hyst-1",
      lastLiveUpdateAt: freshIso,
      minutesToArrival: 20,
      connectionProb: 0.55,
      alertState: "CRITICAL",
      lastAlertedPMake: 0.55,
      lastAlertedDelayMins: 10
    },
    nowMs
  );
  assert.equal(stayCritical.nextState, "CRITICAL");

  const exitCritical = evaluateAlertPolicy(
    {
      journeyId: "j-hyst-2",
      lastLiveUpdateAt: freshIso,
      minutesToArrival: 20,
      connectionProb: 0.7,
      alertState: "CRITICAL",
      lastAlertedPMake: 0.55,
      lastAlertedDelayMins: 10
    },
    nowMs
  );
  assert.equal(exitCritical.nextState, "WATCH");
});

test("evaluateAlertPolicy triggers QUIET_DIGEST once for SAFE near arrival", () => {
  const nowMs = Date.parse("2026-12-19T16:00:00.000Z");
  const freshIso = new Date(nowMs - 60 * 1000).toISOString();

  const first = evaluateAlertPolicy(
    {
      journeyId: "j-safe-1",
      lastLiveUpdateAt: freshIso,
      minutesToArrival: 10,
      connectionProb: 0.92,
      alertState: "SAFE",
      safeAlertSent: false
    },
    nowMs
  );
  assert.equal(first.tier, "QUIET_DIGEST");
  assert.equal(first.shouldAlert, true);

  const second = evaluateAlertPolicy(
    {
      journeyId: "j-safe-1",
      lastLiveUpdateAt: freshIso,
      minutesToArrival: 10,
      connectionProb: 0.92,
      alertState: "SAFE",
      safeAlertSent: true
    },
    nowMs
  );
  assert.equal(second.shouldAlert, false);
});

test("evaluateAlertPolicy tightens polling cadence as arrival approaches", () => {
  const nowMs = Date.parse("2026-12-19T16:00:00.000Z");
  const freshIso = new Date(nowMs - 60 * 1000).toISOString();

  const far = evaluateAlertPolicy(
    { lastLiveUpdateAt: freshIso, minutesToArrival: 45, connectionProb: 0.9 },
    nowMs
  );
  const mid = evaluateAlertPolicy(
    { lastLiveUpdateAt: freshIso, minutesToArrival: 25, connectionProb: 0.9 },
    nowMs
  );
  const near = evaluateAlertPolicy(
    { lastLiveUpdateAt: freshIso, minutesToArrival: 8, connectionProb: 0.9 },
    nowMs
  );

  assert.equal(far.intervalMins, 10);
  assert.equal(mid.intervalMins, 5);
  assert.equal(near.intervalMins, 2);
});