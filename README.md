# Fog Mode — Journey Intelligence for Indian Railways

> **Multi-leg, multi-modal railway journey monitoring, probabilistic connection-risk prediction, and closed-tab serverless alert automation for Indian Railways passengers.**

Most train trackers stop at a single headline number: *"Train is 25 minutes late."* They do not answer the real-world question every passenger asks at a junction: **"Will I still make my next train?"**

**Fog Mode** answers that question end-to-end. It fuses live running status, multi-period delay history, deterministic Monte Carlo reliability simulation, personalized passenger transfer profiles, inter-station road traffic modeling, festival/weekend rush detection, alternative train routing, and an **EventBridge -> Lambda -> SNS** closed-tab alert pipeline into one cohesive platform.

---


| Term | What It Means in Fog Mode |
| :--- | :--- |
| **Leg** | One train segment in a multi-train itinerary (e.g., Train 12704 `SC -> BZA` as Leg 1, Train 12728 `BZA -> VSKP` as Leg 2). |
| **Connection / Buffer** | The time gap between your arriving train's expected arrival and your next train's departure. |
| **Same-station vs. Inter-station transfer** | Changing platforms inside the same station vs. moving across town to another station (incorporating road distance and traffic profiles). |
| **EventBridge Scheduler** | Serverless cron/rate trigger driving background connection checks even when the browser tab is closed. |
| **AWS Lambda Monitors** | Serverless Node.js 20.x functions (`alertMonitor.js`, `journeys.js`) executing journey CRUD and adaptive risk checks. |
| **Amazon SNS** | Pub/sub notification fabric (`fog-mode-connection-alerts`) broadcasting High/Critical warnings and reassuring updates. |
| **Adaptive Polling & Anti-Spam** | Dynamic check cadence (`10m -> 5m -> 2m` as arrival approaches, with overnight-train handling) paired with `lastCheckedAt` throttling and `safeAlertSent` deduplication. |
| **Monte Carlo Reliability Engine** | Seeded probabilistic simulation that evaluates historical delay variability and transfer ranges to compute a reproducible `% chance to make your trip`. |
| **Past Replay / Snapshot Lock** | Protects completed-journey replays from live-run bleed-through so historical audits remain consistent and deterministic. |
| **Festival / Crowd Rush** | Automatic buffer adjustment around major Indian travel peaks (Sankranti/Pongal, Holi, Eid, Durga Puja, Diwali, Chhath, weekends). |
| **AWS SAM / LocalStack DynamoDB** | Serverless infrastructure-as-code (`aws/template.yaml`) supporting local DynamoDB/LocalStack development and cloud deployment. |
| **Loko API** | Backend-proxied Indian Railways intelligence API (`lokox.devh.in`) for search, schedules, live status, delay history, and alternative departures. |

---

## Core Engineering & Capabilities

### 1. Closed-Tab Serverless Alert Pipeline (EventBridge -> Lambda -> SNS)
* **Scheduled EventBridge Trigger:** Drives continuous background evaluation of active journeys (`rate` scheduling in `aws/template.yaml`) so passengers receive alerts even after closing the app.
* **Adaptive Polling Cadence (`aws/src/alertMonitor.js`):** Dynamically tightens monitoring intervals as arrival nears (**10 min -> 5 min -> 2 min**), with overnight-arrival normalization (`minutesUntilArrival`) and `alertsActive` lifecycle guards.
* **Anti-Spam & State Persistence:** Tracks `lastCheckedAt` cooldowns and `safeAlertSent` state directly in DynamoDB (`FogModeJourneys`) so High/Critical alerts escalate clearly while Safe/Moderate journeys avoid notification fatigue.
* **SNS Fan-Out (`fog-mode-connection-alerts`):** Publishes structured risk alerts and updates to Amazon SNS, verified end-to-end with `aws/demo-monitor.js`, `aws/invoke-monitor.js`, and `aws/test-sns.js`.

### 2. Personalized Connection-Risk & Transfer Engine
* **Dynamic Buffer Calculation:** Computes exact required transfer time using:
  * **Platform-aware same-station transfers** (including worst-case handling for multi-platform/ambiguous indicators).
  * **Inter-station transfer modeling** using Haversine coordinates, road-factor scaling, high-traffic hub awareness, and time-of-day traffic profiles.
  * **Passenger profile modifiers** for walking pace, luggage load, mobility/assistance needs, and a built-in safety cushion.
  * **Crowd & festival awareness** driven by DynamoDB holiday records (`FogModeHolidays`) with automatic calendar coverage (including 2026-2027 rush windows such as Sankranti/Pongal).
* **Actionable Risk Tiers:** **Safe**, **Moderate**, **High**, and **Critical** badges, buffer progress bars, and expandable calculation breakdowns.

### 3. Shared Probabilistic Reliability Engine (`shared/reliabilityEngine.js` & `frontend/src/utils/reliabilityEngine.js`)
* **Shared Logic Across Tiers:** Keeps reliability calculations aligned across the platform.
* **Delay History Analytics:** Computes late frequency, classifies station delay patterns, tracks trend direction, and renders inline SVG delay sparklines.
* **Deterministic Seeding:** Produces consistent reliability outputs for identical journey parameters.

### 4. Live, Future & Past Journey Intelligence
* **Destination-Accurate Live Status:** Resolves delays against the passenger's selected destination stop and index.
* **Future Planning Mode:** Leverages historical delay profiles when live tracking has not started.
* **Past Replay Protection:** Guards historical replays against newer active runs with snapshot caching and historical delay lookup.

### 5. Alternative Train Routing & IRCTC Handoff
* Surfaces upcoming trains between transfer and destination stops when a connection is tight or at risk.
* Filters out already-missed services and deduplicates results.
* One-click **Book on IRCTC** copies the selected train and route to the clipboard for rapid booking.

### 6. Multi-Language UX & Resilient Persistence
* **Localized Interface:** Multi-language support (`frontend/src/i18n.js`) persisted across sessions.
* **Notifications Center:** Browser notifications, in-app toasts, and a persistent activity log.
* **Saved Journeys & Auto-Init:** Syncs journeys with DynamoDB (`FogModeJourneys`) alongside local persistence, backed by `backend/setupTables.js`, `backend/seedHolidays.js`, and idempotent startup/fallback handling in `backend/server.js`.
* **Instant Judge Demo:** **Try Demo Journey** preloads a realistic multi-leg corridor with delayed telemetry for immediate evaluation.

---

## Architecture Overview

```text
+-------------------------------------------------------------------------+
|                    EventBridge Schedule (Closed-Tab)                    |
+------------------------------------+------------------------------------+
                                     | Trigger
                                     v
+---------------------+      +---------------+      +--------------------+
|   React Frontend    |      |  AWS Lambda   |      |     Amazon SNS     |
|  App.jsx, i18n.js   |      | alertMonitor  |----->| fog-mode-connection|
|  reliabilityEngine  |      | journeys.js   |      |      -alerts       |
+----------+----------+      +-------+-------+      +--------------------+
           | HTTP (JSON)             | AWS SDK v3
           v                         v
+---------------------+      +------------------------------------------+
|  Node / Express API |----->|          DynamoDB / LocalStack           |
|  server.js, proxy   |      |  - FogModeJourneys (state + anti-spam)   |
|  normalizers.js     |      |  - FogModeHolidays (2026-2027 calendar)  |
+----------+----------+      +------------------------------------------+
           | LOKO_API_KEY (server-side)
           v
+---------------------+
|      Loko API       |
|    lokox.devh.in    |
+---------------------+
```

---

## Actual Repository Structure

```text
FogMode/
|-- .gitignore
|-- aws/
|   |-- .aws-sam/
|   |-- node_modules/
|   |-- src/
|   |   |-- alertMonitor.js
|   |   `-- journeys.js
|   |-- demo-monitor.js
|   |-- env.json
|   |-- invoke-monitor.js
|   |-- package-lock.json
|   |-- package.json
|   |-- template.yaml
|   `-- test-sns.js
|-- backend/
|   |-- node_modules/
|   |-- .env
|   |-- dynamoClient.js
|   |-- lokoClient.js
|   |-- normalizers.js
|   |-- package-lock.json
|   |-- package.json
|   |-- seedHolidays.js
|   |-- server.js
|   `-- setupTables.js
|-- frontend/
|   |-- node_modules/
|   |-- public/
|   |-- src/
|   |   |-- assets/
|   |   |-- utils/
|   |   |   `-- reliabilityEngine.js
|   |   |-- App.css
|   |   |-- App.jsx
|   |   |-- i18n.js
|   |   |-- index.css
|   |   `-- main.jsx
|   |-- .gitignore
|   |-- eslint.config.js
|   |-- index.html
|   |-- package-lock.json
|   |-- package.json
|   |-- README.md
|   `-- vite.config.js
`-- shared/
    `-- reliabilityEngine.js
```

---

## Prerequisites

* **Node.js** (LTS recommended) and `npm`
* **Docker Desktop** (for LocalStack / DynamoDB, SNS, and EventBridge) or an AWS account
* **AWS SAM CLI** (for validating and deploying `aws/template.yaml`)
* **Loko API Key** configured in `backend/.env`

---

## Quick Start (Local / Judge Setup)

### 1. Start LocalStack (DynamoDB, SNS, EventBridge)
```powershell
docker run --rm -it -p 4566:4566 localstack/localstack
```

### 2. Configure `backend/.env`
```env
PORT=5000
LOKO_API_KEY=your_loko_api_key_here
AWS_REGION=us-east-1
DYNAMODB_ENDPOINT=http://localhost:4566
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
JOURNEYS_TABLE=FogModeJourneys
HOLIDAYS_TABLE=FogModeHolidays
AUTO_CREATE_TABLES=true
```

### 3. Initialize Tables, Seed Holidays & Start Backend
```powershell
cd backend
npm install
node setupTables.js
node seedHolidays.js
node server.js
```

### 4. Start Frontend
```powershell
cd frontend
npm install
npm run dev
```

### 5. Verify Serverless Alert Pipeline (`aws/`)
```powershell
cd aws
npm install
node test-sns.js
node demo-monitor.js
node invoke-monitor.js
```

---

## API Endpoints

| Method & Route | Description |
| :--- | :--- |
| `GET /` | Backend health check |
| `GET /api/search/train?q=...` | Train search via Loko |
| `GET /api/search/station?q=...` | Station search via Loko |
| `POST /api/train/schedule` | Schedule retrieval & normalization |
| `POST /api/train/live-status` | Destination-aware live status & replay protection |
| `POST /api/train/delay-history` | Multi-format delay history normalization |
| `POST /api/station/schedule` | Station schedule lookup |
| `POST /api/station/live` | Live station departure/arrival feed |
| `POST /api/trains/between` | Filtered alternative train suggestions |
| `GET /api/journeys` | Retrieve saved journeys |
| `POST /api/journeys` | Persist/sync a journey |
| `DELETE /api/journeys/:id` | Delete a saved journey |
| `GET /api/holidays` | Retrieve festival & holiday rush calendar |

---

## 2-Minute Demo Walkthrough

1. Click **Try Demo Journey** in the Planner to load a realistic multi-leg corridor with delayed telemetry.
2. Click **Analyse** to inspect the risk level, buffer bar, reliability score, delay sparkline, and full calculation breakdown.
3. Click **Find Next Trains** on a tight connection and test **Book on IRCTC**.
4. Switch the date to a weekend or major festival window (such as Sankranti/Pongal) to verify crowd-buffer detection.
5. Click **Save Journey**, open **My Journeys**, and reload to confirm persistence.
6. Run the `aws/` monitor harness (`demo-monitor.js` / `invoke-monitor.js`) to demonstrate adaptive polling, SNS alert fan-out, and `safeAlertSent` anti-spam suppression.

---

## Security & Operational Hygiene

* Keep secrets strictly inside environment files (`backend/.env` and local SAM parameter/env files) and verify `.gitignore` excludes them before pushing.
* Rotate API credentials periodically and after public demos.

---
