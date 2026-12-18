const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});

function minutesUntilArrival(arrivalTimeStr) {
  if (!arrivalTimeStr) return 60;
  const now = new Date();
  const [h, m] = arrivalTimeStr.split(":").map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 60;

  const target = new Date(now);
  target.setHours(h, m, 0, 0);
  let diff = Math.round((target.getTime() - now.getTime()) / 60000);
  if (diff < -720) diff += 1440; // handle overnight trains
  return diff;
}

exports.handler = async () => {
  const tableName = process.env.JOURNEYS_TABLE;
  const topicArn = process.env.ALERTS_TOPIC_ARN;
  const today = new Date().toISOString().slice(0, 10);
  const nowMs = Date.now();

  const { Items = [] } = await ddb.send(new ScanCommand({ TableName: tableName }));
  let checked = 0;
  let alerted = 0;

  for (const journey of Items) {
    if (journey.date !== today) continue;

    // Stop monitoring if alerts are turned off or journey is finished
    if (journey.alertsActive === false) continue;

    const firstLeg = Array.isArray(journey.legs) ? journey.legs[0] : null;
    const minsLeft = minutesUntilArrival(firstLeg?.arrival);

    // Determine adaptive check interval based on proximity to arrival
    let intervalMins = 10;
    if (minsLeft <= 12) intervalMins = 2;
    else if (minsLeft <= 30) intervalMins = 5;

    const lastCheckedMs = journey.lastCheckedAt ? new Date(journey.lastCheckedAt).getTime() : 0;
    if (nowMs - lastCheckedMs < intervalMins * 60 * 1000) continue;

    checked++;
    const risk = journey.overallRisk || "Safe";
    const isRisky = risk === "High" || risk === "Critical";

    // Anti-spam:
    // - If Risky (High/Critical): alert on each adaptive check
    // - If Safe/Moderate: only send 1 reassuring notification
    const shouldAlert = isRisky || !journey.safeAlertSent;

    if (shouldAlert) {
      await sns.send(
        new PublishCommand({
          TopicArn: topicArn,
          Subject: isRisky
            ? `Fog Mode Alert: ${risk} Connection Risk (${minsLeft} min left)`
            : `Fog Mode Update: Connection is ${risk}`,
          Message: isRisky
            ? `Your journey ${journey.title} (${journey.date}) is at ${risk} risk with ~${minsLeft} min until arrival. Open Fog Mode to view alternative trains.`
            : `Good news! Your journey ${journey.title} (${journey.date}) is currently ${risk}. We'll keep watching until you board your next train.`
        })
      );
      alerted++;
    }

    // Save lastCheckedAt (and safeAlertSent if we just sent a Safe/Moderate alert)
    await ddb.send(
      new UpdateCommand({
        TableName: tableName,
        Key: { journeyId: journey.journeyId },
        UpdateExpression: "SET lastCheckedAt = :now, safeAlertSent = :safeSent",
        ExpressionAttributeValues: {
          ":now": new Date(nowMs).toISOString(),
          ":safeSent": isRisky ? Boolean(journey.safeAlertSent) : true
        }
      })
    );
  }

  return { statusCode: 200, checked, alerted };
};