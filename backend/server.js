require("dotenv").config();

const express = require("express");
const cors = require("cors");
const {
    dynamoConfig,
    docClient,
    JOURNEYS_TABLE,
    HOLIDAYS_TABLE
} = require("./dynamoClient");

const { lokoRequest } = require("./lokoClient");

const {
    normalizeSchedule,
    normalizeLiveStatus,
    normalizeDelayHistory
} = require("./normalizers");

const { ScanCommand, PutCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");
const {
    DynamoDBClient,
    CreateTableCommand,
    DescribeTableCommand
} = require("@aws-sdk/client-dynamodb");

const app = express();

const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

app.use(
    cors({
        origin(origin, callback) {
            if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
                return callback(null, true);
            }
            return callback(new Error("Not allowed by CORS"));
        }
    })
);
app.use(express.json({ limit: "64kb" }));

// Lightweight per-IP rate limiter for hackathon demo (no external dependency required)
const rateBuckets = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQ = Number(process.env.RATE_LIMIT_MAX || 120);

app.use("/api", (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const entry = rateBuckets.get(ip);

    if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
        rateBuckets.set(ip, { windowStart: now, count: 1 });
        return next();
    }

    entry.count += 1;
    if (entry.count > RATE_MAX_REQ) {
        return res.status(429).json({ error: "Too many requests. Please retry shortly." });
    }
    return next();
});

const dynamoAdminClient = new DynamoDBClient(dynamoConfig);

const FALLBACK_HOLIDAYS_2026 = [
    { holidayDate: "2026-01-01", name: "New Year Travel Rush", region: "Pan-India", rushDays: 1 },
    { holidayDate: "2026-01-14", name: "Pongal / Makar Sankranti / Bihu", region: "South, East & Northeast India", rushDays: 1 },
    { holidayDate: "2026-01-26", name: "Republic Day Weekend", region: "Pan-India", rushDays: 1 },
    { holidayDate: "2026-03-04", name: "Holi", region: "North, East & West India", rushDays: 1 },
    { holidayDate: "2026-03-19", name: "Ugadi / Gudi Padwa", region: "South & West India", rushDays: 1 },
    { holidayDate: "2026-03-20", name: "Eid-ul-Fitr", region: "Pan-India", rushDays: 1 },
    { holidayDate: "2026-04-14", name: "Rongali Bihu", region: "Assam & Northeast India", rushDays: 1 },
    { holidayDate: "2026-08-15", name: "Independence Day", region: "Pan-India", rushDays: 1 },
    { holidayDate: "2026-08-26", name: "Onam", region: "Kerala & South India", rushDays: 1 },
    { holidayDate: "2026-09-14", name: "Ganesh Chaturthi", region: "Maharashtra & South India", rushDays: 1 },
    { holidayDate: "2026-10-18", name: "Durga Puja / Dussehra", region: "East, Northeast & Pan-India", rushDays: 1 },
    { holidayDate: "2026-11-08", name: "Diwali", region: "Pan-India", rushDays: 2 },
    { holidayDate: "2026-11-15", name: "Chhath Puja", region: "Bihar, Jharkhand, UP & Delhi", rushDays: 1 },
    { holidayDate: "2026-12-24", name: "Christmas / Year-End Rush", region: "Pan-India", rushDays: 1 }
];

const pastLiveStatusCache = new Map();
const tableInitPromises = new Map();
const readyTables = new Set();
let loggedMissingHolidaysTable = false;

function getTodayYMD() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function isMissingTableError(error) {
    return (
        error?.name === "ResourceNotFoundException" ||
        /requested resource not found/i.test(error?.message || "")
    );
}

async function ensureTableExists({ tableName, keyName, seedItems = null }) {
    if (!tableName || !keyName) return false;
    if (readyTables.has(tableName)) return true;
    if (tableInitPromises.has(tableName)) return tableInitPromises.get(tableName);

    const promise = (async () => {
        try {
            await dynamoAdminClient.send(new DescribeTableCommand({ TableName: tableName }));
            readyTables.add(tableName);
            return true;
        } catch (err) {
            if (!isMissingTableError(err)) throw err;
        }

        try {
            await dynamoAdminClient.send(
                new CreateTableCommand({
                    TableName: tableName,
                    AttributeDefinitions: [{ AttributeName: keyName, AttributeType: "S" }],
                    KeySchema: [{ AttributeName: keyName, KeyType: "HASH" }],
                    BillingMode: "PAY_PER_REQUEST"
                })
            );
        } catch (err) {
            if (err?.name !== "ResourceInUseException") throw err;
        }

        for (let i = 0; i < 10; i++) {
            const desc = await dynamoAdminClient.send(new DescribeTableCommand({ TableName: tableName }));
            if (desc?.Table?.TableStatus === "ACTIVE") break;
            await new Promise((resolve) => setTimeout(resolve, 300));
        }

        if (Array.isArray(seedItems) && seedItems.length > 0) {
            const existing = await docClient.send(
                new ScanCommand({ TableName: tableName, Limit: 1 })
            );
            if (!existing.Items || existing.Items.length === 0) {
                for (const item of seedItems) {
                    await docClient.send(new PutCommand({ TableName: tableName, Item: item }));
                }
            }
        }

        readyTables.add(tableName);
        return true;
    })().finally(() => {
        tableInitPromises.delete(tableName);
    });

    tableInitPromises.set(tableName, promise);
    return promise;
}

async function ensureFogModeTables() {
    if (process.env.AUTO_CREATE_TABLES === "false") return;
    await Promise.all([
        ensureTableExists({ tableName: JOURNEYS_TABLE, keyName: "journeyId" }),
        ensureTableExists({
            tableName: HOLIDAYS_TABLE,
            keyName: "holidayDate",
            seedItems: FALLBACK_HOLIDAYS_2026
        })
    ]);
}

// Backend health check
app.get("/", (req, res) => {
    res.json({
        message: "Welcome to Fog Mode API!",
        status: "Backend is running successfully"
    });
});

// Common error handler for Loko requests
async function handleLokoRequest(
    req,
    res,
    endpoint,
    method = "GET",
    normalizer = null
) {
    try {
        const data = await lokoRequest(
            endpoint,
            method,
            method === "POST" ? req.body : null
        );

        const result = normalizer
            ? normalizer(data, req.body?.doj || req.body?.date, req.body?.to)
            : data;

        res.json(result);
    } catch (error) {
        console.error("Loko API error:", error.message);

        res.status(error.status || 500).json({
            error: error.message
        });
    }
}

// Search trains
app.get("/api/search/train", (req, res) => {
    const query = req.query.q;

    if (!query) {
        return res.status(400).json({
            error: "Search query is required."
        });
    }

    handleLokoRequest(
        req,
        res,
        `/search/train?q=${encodeURIComponent(query)}`
    );
});

// Search stations
app.get("/api/search/station", (req, res) => {
    const query = req.query.q;

    if (!query) {
        return res.status(400).json({
            error: "Search query is required."
        });
    }

    handleLokoRequest(
        req,
        res,
        `/search/station?q=${encodeURIComponent(query)}`
    );
});

// Get train schedule
app.post("/api/train/schedule", (req, res) => {
    handleLokoRequest(
        req,
        res,
        "/train/schedule",
        "POST",
        normalizeSchedule
    );
});

// Get live train status (snapshot-locked for past dates)
app.post("/api/train/live-status", async (req, res) => {
    const body = req.body || {};
    const dateStr = String(body.date || "").slice(0, 10);
    const isPastDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && dateStr < getTodayYMD();
    const cacheKey = `${body.train_number || ""}|${dateStr}|${body.from || ""}|${body.to || ""}|${body.toStopIndex ?? ""}`;

    if (isPastDate && pastLiveStatusCache.has(cacheKey)) {
        return res.json({
            ...pastLiveStatusCache.get(cacheKey),
            snapshotLocked: true
        });
    }

    try {
        const data = await lokoRequest("/train/live/status", "POST", body);
        const normalized = normalizeLiveStatus(data, dateStr, body.to, body.toStopIndex);
        if (isPastDate && !normalized.isLiveMismatch && normalized.delayMinutes !== null) {
            pastLiveStatusCache.set(cacheKey, normalized);
        }
        return res.json(normalized);
    } catch (error) {
        console.error("Loko API error:", error.message);
        return res.status(error.status || 500).json({
            error: error.message
        });
    }
});

// Get train delay history
app.post("/api/train/delay-history", (req, res) => {
    handleLokoRequest(
        req,
        res,
        "/train/delay_history",
        "POST",
        normalizeDelayHistory
    );
});

// Get station schedule
app.post("/api/station/schedule", (req, res) => {
    handleLokoRequest(
        req,
        res,
        "/station/schedule",
        "POST"
    );
});

// Get live station information
app.post("/api/station/live", (req, res) => {
    handleLokoRequest(
        req,
        res,
        "/station/live",
        "POST"
    );
});

// Find alternative trains between stations (using Loko's POST /station/live with destination filter `d`)
app.post("/api/trains/between", async (req, res) => {
    const { from, to, hrs = 8, afterTime, excludeTrain } = req.body || {};

    if (!from || !to) {
        return res.status(400).json({
            error: "Both 'from' and 'to' station codes are required."
        });
    }

    try {
        const raw = await lokoRequest("/station/live", "POST", {
            station: from,
            hrs: Number(hrs) || 8,
            d: to
        });

        const list = Array.isArray(raw?.trains) ? raw.trains : [];

        const normalized = list
            .map((item) => ({
                trainNumber: String(
                    item.train_number || item.number || item.trainNo || ""
                ),
                trainName: item.train_name || item.name || "Express",
                departure:
                    item.dep_time ||
                    item.departure_time ||
                    item.expected_dep ||
                    item.dep ||
                    "",
                arrival:
                    item.arr_time ||
                    item.arrival_time ||
                    item.expected_arr ||
                    item.arr ||
                    "",
                platform: item.platform || null
            }))
            .filter((t) => t.trainNumber && t.trainNumber !== String(excludeTrain || ""));

        let filtered = normalized;
        if (afterTime && /^\d{2}:\d{2}$/.test(afterTime)) {
            const [ah, am] = afterTime.split(":").map(Number);
            const minMinutes = ah * 60 + am;

            filtered = normalized.filter((t) => {
                if (!t.departure || !/^\d{2}:\d{2}/.test(t.departure)) return true;
                const [dh, dm] = t.departure.slice(0, 5).split(":").map(Number);
                if (!Number.isInteger(dh) || !Number.isInteger(dm)) return true;
                return dh * 60 + dm >= minMinutes;
            });
        }

        // Deduplicate by trainNumber so the same train doesn't appear twice
        const seen = new Set();
        const unique = filtered.filter((t) => {
            if (seen.has(t.trainNumber)) return false;
            seen.add(t.trainNumber);
            return true;
        });

        return res.json({ trains: unique.slice(0, 4) });
    } catch (error) {
        console.error("trains/between error:", error.message);

        return res.status(error.status || 500).json({
            error: error.message || "Unable to fetch alternative trains right now."
        });
    }
});

// List saved journeys from DynamoDB
app.get("/api/journeys", async (req, res) => {
    try {
        if (process.env.AUTO_CREATE_TABLES !== "false") {
            await ensureTableExists({ tableName: JOURNEYS_TABLE, keyName: "journeyId" });
        }
        const data = await docClient.send(
            new ScanCommand({ TableName: JOURNEYS_TABLE })
        );
        res.json({ journeys: data.Items || [] });
    } catch (error) {
        if (isMissingTableError(error)) {
            return res.json({
                journeys: [],
                source: "fallback_empty",
                warning: `Table "${JOURNEYS_TABLE}" not found`
            });
        }
        console.error("DynamoDB GET /api/journeys error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

// Save a journey to DynamoDB
app.post("/api/journeys", async (req, res) => {
    try {
        if (process.env.AUTO_CREATE_TABLES !== "false") {
            await ensureTableExists({ tableName: JOURNEYS_TABLE, keyName: "journeyId" });
        }
        const body = req.body || {};
        if (typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({ error: "Journey object is required" });
        }
        const journeyId = String(body.id || body.journeyId || Date.now()).slice(0, 128);
        const item = {
            ...body,
            journeyId,
            updatedAt: new Date().toISOString()
        };
        await docClient.send(
            new PutCommand({ TableName: JOURNEYS_TABLE, Item: item })
        );
        res.status(201).json({ journey: item });
    } catch (error) {
        console.error("DynamoDB POST /api/journeys error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

// Delete a journey from DynamoDB
app.delete("/api/journeys/:id", async (req, res) => {
    try {
        const id = String(req.params.id || "");
        if (!id || id.length > 128) {
            return res.status(400).json({ error: "Invalid journey id" });
        }
        await docClient.send(
            new DeleteCommand({
                TableName: JOURNEYS_TABLE,
                Key: { journeyId: id }
            })
        );
        res.json({ deleted: id });
    } catch (error) {
        console.error("DynamoDB DELETE /api/journeys error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

app.get("/api/holidays", async (req, res) => {
    try {
        if (process.env.AUTO_CREATE_TABLES !== "false") {
            await ensureTableExists({
                tableName: HOLIDAYS_TABLE,
                keyName: "holidayDate",
                seedItems: FALLBACK_HOLIDAYS_2026
            });
        }

        const data = await docClient.send(
            new ScanCommand({ TableName: HOLIDAYS_TABLE })
        );
        res.json({ holidays: data.Items || [] });
    } catch (error) {
        if (isMissingTableError(error)) {
            if (!loggedMissingHolidaysTable) {
                loggedMissingHolidaysTable = true;
                console.warn(
                    `DynamoDB GET /api/holidays: table "${HOLIDAYS_TABLE}" not found; serving fallback 2026 calendar.`
                );
            }
            return res.json({
                holidays: FALLBACK_HOLIDAYS_2026,
                source: "fallback_calendar",
                warning: `Table "${HOLIDAYS_TABLE}" not found`
            });
        }

        console.error("DynamoDB GET /api/holidays error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

// Return JSON on CORS rejections instead of an HTML error page
app.use((err, req, res, next) => {
    if (err?.message === "Not allowed by CORS") {
        return res.status(403).json({ error: "Origin not allowed by CORS" });
    }
    return next(err);
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, async () => {
    console.log(`Fog Mode server running on port ${PORT}`);
    try {
        await ensureFogModeTables();
    } catch (err) {
        console.warn("Startup DynamoDB table init skipped:", err.message);
    }
});