const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const {
  DynamoDBDocumentClient,
  ScanCommand,
  PutCommand,
  DeleteCommand
} = require("@aws-sdk/lib-dynamodb");

const isLocal = Boolean(process.env.DYNAMODB_ENDPOINT);

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || "us-east-1",
  ...(isLocal && {
    endpoint: process.env.DYNAMODB_ENDPOINT,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || "test",
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || "test"
    }
  })
});

const docClient = DynamoDBDocumentClient.from(client);
const TABLE_NAME = process.env.JOURNEYS_TABLE || "FogModeJourneys";

const headers = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*"
};

exports.handler = async (event) => {
  try {
    const method = event.requestContext?.http?.method || event.httpMethod;

    if (method === "GET") {
      const res = await docClient.send(new ScanCommand({ TableName: TABLE_NAME }));
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ journeys: res.Items || [] })
      };
    }

    if (method === "POST") {
      const body = JSON.parse(event.body || "{}");
      const item = {
        journeyId: String(body.id || Date.now()),
        ...body,
        updatedAt: new Date().toISOString()
      };
      await docClient.send(new PutCommand({ TableName: TABLE_NAME, Item: item }));
      return {
        statusCode: 201,
        headers,
        body: JSON.stringify({ journey: item })
      };
    }

    if (method === "DELETE") {
      const id = event.pathParameters?.id;
      if (!id) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Missing journey id" })
        };
      }
      await docClient.send(
        new DeleteCommand({
          TableName: TABLE_NAME,
          Key: { journeyId: String(id) }
        })
      );
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ deleted: id })
      };
    }

    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" })
    };
  } catch (err) {
    console.error("Journeys Lambda error:", err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message })
    };
  }
};