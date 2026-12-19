process.env.AWS_REGION = "us-east-1";
process.env.AWS_ENDPOINT_URL = "http://localhost:4566";
process.env.AWS_ACCESS_KEY_ID = "test";
process.env.AWS_SECRET_ACCESS_KEY = "test";
process.env.JOURNEYS_TABLE = "FogModeJourneys";
process.env.ALERTS_TOPIC_ARN =
  "arn:aws:sns:us-east-1:000000000000:fog-mode-connection-alerts";

const { handler } = require("./src/alertMonitor");

(async () => {
  const firstRun = await handler({ source: "local-test", tick: 1 });
  console.log("Tick 1 (should alert & set safeAlertSent=true):", firstRun);

  const secondRun = await handler({ source: "local-test", tick: 2 });
  console.log("Tick 2 (should suppress duplicate alert):", secondRun);
})();
