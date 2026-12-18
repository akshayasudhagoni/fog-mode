const { SNSClient, CreateTopicCommand, SubscribeCommand, PublishCommand } = require("@aws-sdk/client-sns");

const sns = new SNSClient({
  endpoint: "http://localhost:4566",
  region: "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
  requestHandler: { requestTimeout: 5000 }
});

(async () => {
  try {
    console.log("Connecting to LocalStack SNS...");
    const { TopicArn } = await sns.send(new CreateTopicCommand({ Name: "fog-mode-connection-alerts" }));
    console.log("Topic created:", TopicArn);

    await sns.send(new SubscribeCommand({
      TopicArn,
      Protocol: "email",
      Endpoint: "demo@fogmode.local"
    }));
    console.log("Subscribed demo@fogmode.local");

    const pub = await sns.send(new PublishCommand({
      TopicArn,
      Subject: "Fog Mode Alert: Critical Connection Risk (12 min left)",
      Message: "Your journey Secunderabad Jn -> Visakhapatnam Jn is at Critical risk. Train 12704 is delayed by 45 min."
    }));
    console.log("Published! MessageId:", pub.MessageId);
  } catch (err) {
    console.error("SNS Test Error:", err.message || err);
  }
})();