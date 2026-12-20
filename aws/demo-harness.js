const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const {
  DynamoDBDocumentClient,
  PutCommand,
  GetCommand,
  UpdateCommand,
  DeleteCommand
} = require("@aws-sdk/lib-dynamodb");
const { handler } = require("./src/alertMonitor");

const REGION = process.env.AWS_REGION || "us-east-1";
const ENDPOINT = process.env.DYNAMODB_ENDPOINT || "http://localhost:4566";
const TABLE_NAME = process.env.JOURNEYS_TABLE || "FogModeJourneys";

const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: REGION,
    endpoint: ENDPOINT,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test"
    }
  })
);

async function main() {
  const journeyId = "demo-harness-risky-1";
  const todayUtc = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  // 1. Seed a risky journey due for monitoring right now
  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        journeyId,
        title: "Demo SC -> BZA -> VSKP",
        date: todayUtc,
        alertsActive: true,
        completed: false,
        alertState: "SAFE",
        safeAlertSent: false,
        lastCheckedAt: null,
        lastLiveUpdateAt: nowIso,
        minutesToArrival: 10,
        delayMinutes: 45,
        scheduledBufferMins: 20,
        transferP80Mins: 20,
        transferP90Mins: 28,
        legs: [{ trainNumber: "12704", arrival: "21:20" }]
      }
    })
  );

  // 2. Tick 1: should check and alert (if ALERTS_TOPIC_ARN is set)
  const tick1 = await handler();
  console.log("Tick 1 (initial alert):", JSON.stringify(tick1, null, 2));

  // 3. Tick 2: immediate re-run should be throttled by intervalMins cooldown
  const tick2 = await handler();
  console.log("Tick 2 (cooldown check):", JSON.stringify(tick2, null, 2));

  // 4. Clear lastCheckedAt to simulate next poll window & inspect persisted state
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { journeyId },
      UpdateExpression: "REMOVE lastCheckedAt"
    })
  );
  const tick3 = await handler();
  console.log("Tick 3 (next poll window):", JSON.stringify(tick3, null, 2));

  const { Item } = await ddb.send(
    new GetCommand({ TableName: TABLE_NAME, Key: { journeyId } })
  );
  console.log("Persisted item:", JSON.stringify({
    journeyId: Item?.journeyId,
    alertState: Item?.alertState,
    safeAlertSent: Item?.safeAlertSent,
    lastAlertedPMake: Item?.lastAlertedPMake,
    lastAlertedDelayMins: Item?.lastAlertedDelayMins,
    nextPollIntervalMins: Item?.nextPollIntervalMins
  }, null, 2));

  if (process.env.CLEANUP_DEMO === "true") {
    await ddb.send(new DeleteCommand({ TableName: TABLE_NAME, Key: { journeyId } }));
    console.log("Cleaned up demo item:", journeyId);
  }
}

main().catch((err) => {
  console.error("Demo harness failed:", err);
  process.exit(1);
});