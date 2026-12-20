# Fog Mode — Journey Intelligence for Indian Railways

> **Multi-leg, multi-modal railway journey monitoring, probabilistic connection-risk prediction, and closed-tab serverless alert automation for Indian Railways passengers.**

![AWS Region](https://img.shields.io/badge/AWS-ap--south--1-FF9900?logo=amazonaws&logoColor=white)
![Stack](https://img.shields.io/badge/SAM-fogmode--stack-232F3E?logo=amazonaws&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-20.x-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-Vite-61DAFB?logo=react&logoColor=black)

Most train trackers stop at a single headline number: *"Train is 25 minutes late."* They do not answer the real-world question every passenger asks at a junction: **"Will I still make my next train?"**

**Fog Mode** answers that question end-to-end. It fuses live running status, multi-period delay history, deterministic Monte Carlo reliability simulation, personalized passenger transfer profiles, inter-station road traffic modeling, festival/weekend rush detection, alternative train routing, and a **live AWS EventBridge → Lambda → SNS** closed-tab alert pipeline deployed in **`ap-south-1` (Mumbai)** into one cohesive platform.

---

## Live AWS Deployment Status (`ap-south-1`)

| Component | Status | Details |
| :--- | :--- | :--- |
| **CloudFormation Stack** | ✅ Live | `fogmode-stack` in **Asia Pacific (Mumbai) `ap-south-1`** |
| **Deployment Bucket** | ✅ Verified | Explicit S3 bucket `fogmode-sam-deploy-019418280174` (used to bypass an org-level SCP block on SAM's managed default stack) |
| **HTTP API + DynamoDB** | ✅ Smoke-Tested | Live `POST` → `GET` → `DELETE` round-trip verified on `/journeys` against `FogModeJourneys` |
| **EventBridge Scheduler** | ✅ Running | `fog-mode-alert-check-schedule` firing `AlertMonitorFunction` at `rate(2 minutes)` |
| **Amazon SNS Email Alerts** | ✅ Delivered | Real alert email verified end-to-end via `AlertsTopicURN` |
| **Local Parity** | ✅ Supported | Docker + LocalStack + SAM local workflow for offline demos and testing |

---

## Proof of Live Cloud Execution

### 1. CloudFormation Stack Outputs (`ApiUrl` & `AlertsTopicURN`)
![CloudFormation Outputs](docs/screenshots/cfn-outputs.png)

### 2. Live API Smoke Test (`POST` → `GET` → `DELETE` on `FogModeJourneys`)
![Live API Smoke Test](docs/screenshots/api-smoke-test.png)

### 3. Real SNS Email Alert Delivery
![SNS Email Alert](docs/screenshots/sns-email-alert.png)

### 4. EventBridge `rate(2 minutes)` Execution in CloudWatch Logs
![CloudWatch Logs](docs/screenshots/cloudwatch-schedule.png)

---

## Key Concepts

| Term | What It Means in Fog Mode |
| :--- | :--- |
| **Leg** | One train segment in a multi-train itinerary (e.g., Train 12704 `SC -> BZA` as Leg 1, Train 12728 `BZA -> VSKP` as Leg 2). |
| **Connection / Buffer** | The time gap between your arriving train's expected arrival and your next train's departure. |
| **Same-station vs. Inter-station transfer** | Changing platforms inside the same station vs. moving across town to another station (incorporating road distance and traffic profiles). |
| **EventBridge Scheduler** | Serverless cron/rate trigger (`rate(2 minutes)`) driving background connection checks even when the browser tab is closed. |
| **AWS Lambda Monitors** | Serverless Node.js 20.x functions (`alertMonitor.js`, `journeys.js`) executing journey CRUD and adaptive risk checks. |
| **Amazon SNS** | Pub/sub notification fabric (`AlertsTopicURN` / `fog-mode-connection-alerts`) broadcasting High/Critical warnings and reassuring updates to email subscribers. |
| **Adaptive Polling & Anti-Spam** | Dynamic check cadence (`10m -> 5m -> 2m` as arrival approaches, with overnight-train handling) paired with `lastCheckedAt` throttling and `safeAlertSent` deduplication. |
| **Monte Carlo Reliability Engine** | Seeded probabilistic simulation that evaluates historical delay variability and transfer ranges to compute a reproducible `% chance to make your trip`. |
| **Past Replay / Snapshot Lock** | Protects completed-journey replays from live-run bleed-through so historical audits remain consistent and deterministic. |
| **Festival / Crowd Rush** | Automatic buffer adjustment around major Indian travel peaks (Sankranti/Pongal, Holi, Eid, Durga Puja, Diwali, Chhath, weekends). |
| **AWS SAM / LocalStack DynamoDB** | Serverless infrastructure-as-code (`aws/template.yaml`) supporting both live AWS (`ap-south-1`) deployment and local DynamoDB/LocalStack development. |
| **Loko API** | Backend-proxied Indian Railways intelligence API (`lokox.devh.in`) for search, schedules, live status, delay history, and alternative departures. |

---

## Core Engineering & Capabilities

### 1. Closed-Tab Serverless Alert Pipeline (EventBridge → Lambda → SNS)
- **Scheduled EventBridge Trigger:** Drives continuous background evaluation of active journeys (`rate(2 minutes)` in `aws/template.yaml`) so passengers receive alerts even after closing the app.
- **Adaptive Polling Cadence (`aws/src/alertMonitor.js`):** Dynamically tightens monitoring intervals as arrival nears (**10 min → 5 min → 2 min**), with overnight-arrival normalization (`minutesUntilArrival`) and `alertsActive` lifecycle guards.
- **Anti-Spam & State Persistence:** Tracks `lastCheckedAt` cooldowns and `safeAlertSent` state directly in DynamoDB (`FogModeJourneys`) so High/Critical alerts escalate clearly while Safe/Moderate journeys avoid notification fatigue.
- **SNS Fan-Out (`AlertsTopicURN`):** Publishes structured risk alerts and updates to Amazon SNS—verified both locally (`aws/demo-monitor.js`, `aws/invoke-monitor.js`, `aws/test-sns.js`) and via real email delivery in **`ap-south-1`**.

### 2. Personalized Connection-Risk & Transfer Engine
- **Dynamic Buffer Calculation:** Computes exact required transfer time using:
  - **Platform-aware same-station transfers** (including worst-case handling for multi-platform/ambiguous indicators).
  - **Inter-station transfer modeling** using Haversine coordinates, road-factor scaling, high-traffic hub awareness, and time-of-day traffic profiles.
  - **Passenger profile modifiers** for walking pace, luggage load, mobility/assistance needs, and a built-in safety cushion.
  - **Crowd & festival awareness** driven by DynamoDB holiday records (`FogModeHolidays`) with automatic calendar coverage (including 2026–2027 rush windows such as Sankranti/Pongal).
- **Actionable Risk Tiers:** **Safe**, **Moderate**, **High**, and **Critical** badges, buffer progress bars, and expandable calculation breakdowns.

### 3. Shared Probabilistic Reliability Engine (`shared/reliabilityEngine.js` & `frontend/src/utils/reliabilityEngine.js`)
- **Shared Logic Across Tiers:** Keeps reliability calculations aligned across the platform.
- **Delay History Analytics:** Computes late frequency, classifies station delay patterns, tracks trend direction, and renders inline SVG delay sparklines.
- **Deterministic Seeding:** Produces consistent reliability outputs for identical journey parameters.

### 4. Live, Future & Past Journey Intelligence
- **Destination-Accurate Live Status:** Resolves delays against the passenger's selected destination stop and index.
- **Future Planning Mode:** Leverages historical delay profiles when live tracking has not started.
- **Past Replay Protection:** Guards historical replays against newer active runs with snapshot caching and historical delay lookup.

### 5. Alternative Train Routing & IRCTC Handoff
- Surfaces upcoming trains between transfer and destination stops when a connection is tight or at risk.
- Filters out already-missed services and deduplicates results.
- One-click **Book on IRCTC** copies the selected train and route to the clipboard for rapid booking.

### 6. Multi-Language UX & Resilient Persistence
- **Localized Interface:** Multi-language support (`frontend/src/i18n.js`) persisted across sessions.
- **Notifications Center:** Browser notifications, in-app toasts, and a persistent activity log.
- **Saved Journeys & Auto-Init:** Syncs journeys with DynamoDB (`FogModeJourneys`) alongside local persistence, backed by `backend/setupTables.js`, `backend/seedHolidays.js`, and idempotent startup/fallback handling in `backend/server.js`.
- **Instant Judge Demo:** **Try Demo Journey** preloads a realistic multi-leg corridor with delayed telemetry for immediate evaluation.

---

## Architecture Overview

```text
+-------------------------------------------------------------------------+
|                    EventBridge Schedule (rate 2 min)                    |
+------------------------------------+------------------------------------+
                                     | Trigger
                                     v
+---------------------+      +---------------+      +--------------------+
|   React Frontend    |      |  AWS Lambda   |      |     Amazon SNS     |
|  App.jsx, i18n.js   |      | alertMonitor  |----->|   AlertsTopicURN   |
|  reliabilityEngine  |      | journeys.js   |      |   (Email Alerts)   |
+----------+----------+      +-------+-------+      +--------------------+
           | HTTP (JSON)             | AWS SDK v3
           v                         v
+---------------------+      +------------------------------------------+
|  Node / Express API |----->|     DynamoDB (ap-south-1 / LocalStack)   |
|  server.js, proxy   |      |  - FogModeJourneys (state + anti-spam)   |
|  normalizers.js     |      |  - FogModeHolidays (2026-2027 calendar)  |
+----------+----------+      +------------------------------------------+
           | LOKO_API_KEY (server-side)
           v
+---------------------+
|      Loko API       |
|    lokox.devh.in    |
+---------------------+

Actual Repository Structure

FogMode/
|-- .gitignore
|-- docs/
|   `-- screenshots/
|       |-- api-smoke-test.png
|       |-- cfn-outputs.png
|       |-- cloudwatch-schedule.png
|       `-- sns-email-alert.png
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

## Prerequisites

- **Node.js** (LTS recommended) and `npm`
- **Docker Desktop** (for LocalStack / DynamoDB, SNS, and EventBridge) or an AWS account
- **AWS SAM CLI** (for validating and deploying `aws/template.yaml`)
- **Loko API Key** configured in `backend/.env`

---

## Quick Start (Local / Judge Setup)

### 1. Start LocalStack (DynamoDB, SNS, EventBridge)

```powershell
docker run --rm -it -p 4566:4566 localstack/localstack
```

### 2. Configure `backend/.env`

```dotenv
PORT=5000
LOKO_API_KEY=your_loko_api_key_here
AWS_REGION=ap-south-1
DYNAMODB_ENDPOINT=http://localhost:4566
AWS_ACCESS_KEY_ID=test
AWS_SECRET_ACCESS_KEY=test
JOURNEYS_TABLE=FogModeJourneys
HOLIDAYS_TABLE=FogModeHolidays
AUTO_CREATE_TABLES=true
ALLOWED_ORIGINS=http://localhost:5173
RATE_LIMIT_MAX=120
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
VITE_API_BASE_URL=http://localhost:5000 npm run dev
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

## Deploy to Live AWS (`ap-south-1`)

If your AWS account belongs to an organization with an SCP blocking `cloudformation:GetTemplate` on SAM's managed default stack, bypass `--resolve-s3` with an explicit S3 bucket in the same region:

```powershell
cd aws
$SAM = "C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd"
& $SAM deploy `
  --region ap-south-1 `
  --stack-name fogmode-stack `
  --s3-bucket fogmode-sam-deploy-019418280174 `
  --capabilities CAPABILITY_IAM
  --parameter-overrides AllowedOrigins="*"
```

After deployment:

1. Copy `ApiUrl` and `AlertsTopicArn` from **CloudFormation -> `fogmode-stack` -> Outputs**.
2. Subscribe your email to `AlertsTopicArn` in **Amazon SNS** and click **Confirm subscription** in your inbox.
3. Verify the API round-trip:

```powershell
$API = "<YOUR_API_URL>"
Invoke-RestMethod -Method Post -Uri "$API/journeys" -ContentType "application/json" -Body '{"journeyId":"live-test-1","id":"live-test-1","title":"Secunderabad Jn -> Visakhapatnam Jn","date":"2026-12-20","overallRisk":"Critical"}'
Invoke-RestMethod -Method Get -Uri "$API/journeys"
Invoke-RestMethod -Method Delete -Uri "$API/journeys/live-test-1"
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

Implemented Hardening, Limitations & Future Improvements

Implemented (Monitoring & API Guards): Explicit Asia/Kolkata date/clock math, staleness/delay penalties on connectionProb, SAFE/WATCH/CRITICAL hysteresis, SNS-gated alert state updates, env-driven VITE_API_BASE_URL, ALLOWED_ORIGINS allowlisting, 64kb body limits, and basic per-IP /api rate limiting.

Auth & Tenancy Scope (Hackathon): /journeys does not yet enforce Cognito/JWT authentication or per-user ownership isolation.

Alert Delivery Scope: Closed-tab alerts currently ship via Amazon SNS email; SMS/push channels remain on the roadmap.

Advisory Disclaimer: Reliability scores and connection alerts are schedule/telemetry estimates only and do not confirm live berth or seat availability.

Crowdsourced Platform Signals: Fuse official/historical platform data with opt-in passenger reports for last-minute junction shifts.

Multi-Modal Transit Feeds: Integrate live city bus/metro APIs for inter-station transfers instead of relying solely on distance/time-of-day heuristics.