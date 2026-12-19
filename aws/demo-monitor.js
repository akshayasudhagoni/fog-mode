const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, GetCommand } = require("@aws-sdk/lib-dynamodb");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");

const REGION = process.env.AWS_REGION || "us-east-1";
const ENDPOINT = process.env.DYNAMODB_ENDPOINT || "http://localhost:4566";
const TABLE = process.env.JOURNEYS_TABLE || "FogModeJourneys";
const TOPIC_ARN =
  process.env.ALERTS_TOPIC_ARN ||
  `arn:aws:sns:${REGION}:000000000000:fog-mode-connection-alerts`;

const creds = { accessKeyId: "test", secretAccessKey: "test" };
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ endpoint: ENDPOINT, region: REGION, credentials: creds }));
const sns = new SNSClient({ endpoint: ENDPOINT, region: REGION, credentials: creds });

function getPollCadenceMinutes(minutesToArrival) {
  if (minutesToArrival <= 12) return 2;
  if (minutesToArrival <= 30) return 5;
  return 10;
}

async function runDemo() {
  const journeyId = "demo-sc-vskp-001";
  const journey = {
    journeyId,
    title: "Secunderabad Jn → Visakhapatnam Jn",
    date: new Date().toISOString().slice(0, 10),
    overallRisk: "Critical",
    minutesToArrival: 12,
    delayMinutes: 45,
    safeAlertSent: false,
    updatedAt: new Date().toISOString()
  };

  await ddb.send(new PutCommand({ TableName: TABLE, Item: journey }));
  console.log("1. Saved/mutated journey in DynamoDB:", journeyId, "delay:", journey.delayMinutes, "min");

  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { journeyId } }));
  const cadence = getPollCadenceMinutes(Item.minutesToArrival);
  console.log(`2. Adaptive polling cadence: ${cadence}m (arrival in ${Item.minutesToArrival}m)`);

  if (Item.overallRisk === "Critical" && !Item.safeAlertSent) {
    const pub = await sns.send(new PublishCommand({
      TopicArn: TOPIC_ARN,
      Subject: `Fog Mode Alert: ${Item.overallRisk} Risk (${Item.minutesToArrival}m left)`,
      Message: `${Item.title} — Leg 1 delayed by ${Item.delayMinutes} min. Poll cadence: ${cadence}m.`
    }));
    console.log("3. Published SNS alert. MessageId:", pub.MessageId);

    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: { ...Item, safeAlertSent: true, lastAlertedAt: new Date().toISOString() }
    }));
    console.log("4. Marked safeAlertSent=true (anti-spam active).");
  }

  // Second pass proves anti-spam suppression
  const { Item: secondCheck } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { journeyId } }));
  if (secondCheck.safeAlertSent) {
    console.log("5. Second monitor tick: alert suppressed by safeAlertSent flag.");
  }
}

runDemo().catch((err) => {
  console.error("Demo monitor failed:", err.message || err);
  process.exit(1);
});