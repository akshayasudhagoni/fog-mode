require("dotenv").config();

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");

const dynamoConfig = {
    region: process.env.AWS_REGION || "us-east-1",
    endpoint: process.env.DYNAMODB_ENDPOINT || "http://localhost:4566",
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test"
    }
};

const client = new DynamoDBClient(dynamoConfig);

const docClient = DynamoDBDocumentClient.from(client);

const JOURNEYS_TABLE = process.env.JOURNEYS_TABLE || "FogModeJourneys";
const HOLIDAYS_TABLE = process.env.HOLIDAYS_TABLE || "FogModeHolidays";

module.exports = { client, dynamoConfig, docClient, JOURNEYS_TABLE, HOLIDAYS_TABLE };