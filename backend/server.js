const express = require("express");
const cors = require("cors");
const { docClient, JOURNEYS_TABLE, HOLIDAYS_TABLE } = require("./dynamoClient");
require("dotenv").config();

const { lokoRequest } = require("./lokoClient");

const {
    normalizeSchedule,
    normalizeLiveStatus,
    normalizeDelayHistory
} = require("./normalizers");

const { ScanCommand, PutCommand, DeleteCommand } = require("@aws-sdk/lib-dynamodb");

const app = express();

app.use(cors());
app.use(express.json());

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
            ? normalizer(data, req.body?.doj || req.body?.date)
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

// Get live train status
app.post("/api/train/live-status", (req, res) => {
    handleLokoRequest(
        req,
        res,
        "/train/live/status",
        "POST",
        normalizeLiveStatus
    );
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

// List saved journeys from DynamoDB (LocalStack)
app.get("/api/journeys", async (req, res) => {
    try {
        const data = await docClient.send(
            new ScanCommand({ TableName: JOURNEYS_TABLE })
        );
        res.json({ journeys: data.Items || [] });
    } catch (error) {
        console.error("DynamoDB GET /api/journeys error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

// Save a journey to DynamoDB (LocalStack)
app.post("/api/journeys", async (req, res) => {
    try {
        const body = req.body || {};
        const item = {
            journeyId: String(body.id || Date.now()),
            ...body,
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

// Delete a journey from DynamoDB (LocalStack)
app.delete("/api/journeys/:id", async (req, res) => {
    try {
        await docClient.send(
            new DeleteCommand({
                TableName: JOURNEYS_TABLE,
                Key: { journeyId: String(req.params.id) }
            })
        );
        res.json({ deleted: req.params.id });
    } catch (error) {
        console.error("DynamoDB DELETE /api/journeys error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

app.get("/api/holidays", async (req, res) => {
    try {
        const data = await docClient.send(
            new ScanCommand({ TableName: HOLIDAYS_TABLE })
        );
        res.json({ holidays: data.Items || [] });
    } catch (error) {
        console.error("DynamoDB GET /api/holidays error:", error.message);
        res.status(500).json({ error: error.message });
    }
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`Fog Mode server running on port ${PORT}`);
});