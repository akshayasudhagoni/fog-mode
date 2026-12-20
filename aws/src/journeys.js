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
const MAX_BODY_BYTES = 64 * 1024;

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "*")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function resolveCorsOrigin(event) {
  if (allowedOrigins.includes("*")) return "*";
  const reqOrigin = event?.headers?.origin || event?.headers?.Origin || "";
  return allowedOrigins.includes(reqOrigin) ? reqOrigin : allowedOrigins[0] || "";
}

function buildHeaders(event) {
  const origin = resolveCorsOrigin(event);
  return {
    "Content-Type": "application/json",
    ...(origin && { "Access-Control-Allow-Origin": origin }),
    ...(origin && origin !== "*" && { Vary: "Origin" })
  };
}

exports.handler = async (event) => {
  const headers = buildHeaders(event);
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
      const rawBody = event.body || "{}";
      if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
        return {
          statusCode: 413,
          headers,
          body: JSON.stringify({ error: "Payload too large" })
        };
      }

      let body;
      try {
        body = JSON.parse(rawBody);
      } catch {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Invalid JSON body" })
        };
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Journey object is required" })
        };
      }

      const journeyId = String(body.id || body.journeyId || Date.now()).slice(0, 128);
      const item = {
        journeyId,
        ...body,
        journeyId,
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
      if (!id || String(id).length > 128) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Invalid or missing journey id" })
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
      body: JSON.stringify({ error: "Internal server error" })
    };
  }
};