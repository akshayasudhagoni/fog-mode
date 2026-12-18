const { DynamoDBClient, CreateTableCommand } = require("@aws-sdk/client-dynamodb");

const client = new DynamoDBClient({
    region: process.env.AWS_REGION || "us-east-1",
    endpoint: process.env.DYNAMODB_ENDPOINT || "http://localhost:4566",
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test"
    }
});

async function createTable(name, partitionKey) {
    try {
        await client.send(new CreateTableCommand({
            TableName: name,
            AttributeDefinitions: [{ AttributeName: partitionKey, AttributeType: "S" }],
            KeySchema: [{ AttributeName: partitionKey, KeyType: "HASH" }],
            BillingMode: "PAY_PER_REQUEST"
        }));
        console.log(`Created table: ${name}`);
    } catch (err) {
        if (err.name === "ResourceInUseException") {
            console.log(`Table already exists: ${name}`);
        } else {
            console.error(`Error creating ${name}:`, err.message);
        }
    }
}

async function run() {
    await createTable("FogModeJourneys", "journeyId");
    await createTable("FogModeHolidays", "holidayDate");
}

run();