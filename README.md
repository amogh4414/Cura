# Cura — ML-Powered Customer Complaint Classification & Resolution System

**Cura** is an end-to-end customer complaint triage, verification, and resolution management prototype built with **Scikit-learn**, **FastAPI**, **Google Apps Script**, **Gmail**, **Google Sheets**, and the **Gemini API** (`gemini-3.5-flash-lite`).

It ingests customer complaints from Gmail, classifies them into **`Service`** or **`Product`** using a hybrid **PID-detection + TF-IDF / Logistic Regression** pipeline, verifies product ownership against Google Sheets, generates policy-grounded resolutions via category-specialist Gemini prompts, manages manager/customer approvals with single-use action tokens, and displays live ticket status on a web dashboard.

> **Additional Project Docs (Preserved Companions):**
> - [MLOPS_ARCHITECTURE.md](MLOPS_ARCHITECTURE.md) — Detailed MLOps lifecycle, data leakage controls, and system flowcharts
> - [STARTUP_GUIDE.md](STARTUP_GUIDE.md) — Quick Windows PowerShell commands to start the API and tunnel

---

## Table of Contents

1. [Problem Statement & Motivation](#1-problem-statement--motivation)
2. [Key Features](#2-key-features)
3. [System Architecture](#3-system-architecture)
4. [Technology Stack](#4-technology-stack)
5. [Project Folder Structure](#5-project-folder-structure)
6. [End-to-End Workflow](#6-end-to-end-workflow)
7. [ML Pipeline Explanation](#7-ml-pipeline-explanation)
8. [Hybrid Classification & Verification Logic](#8-hybrid-classification--verification-logic)
9. [FastAPI Endpoints & Examples](#9-fastapi-endpoints--examples)
10. [Gemini API Integration](#10-gemini-api-integration)
11. [Google Apps Script Orchestration](#11-google-apps-script-orchestration)
12. [Google Sheets Database Structure](#12-google-sheets-database-structure)
13. [Service & Product Workflows](#13-service--product-workflows)
14. [Manager & Customer Approval Workflows](#14-manager--customer-approval-workflows)
15. [Security Mechanisms & Safeguards](#15-security-mechanisms--safeguards)
16. [Installation & Setup Instructions](#16-installation--setup-instructions)
17. [Environment Variables & Script Properties](#17-environment-variables--script-properties)
18. [Training the Model](#18-training-the-model)
19. [Starting the FastAPI Server & Tunnel](#19-starting-the-fastapi-server--tunnel)
20. [Configuring Google Apps Script](#20-configuring-google-apps-script)
21. [Deploying the Apps Script Web App](#21-deploying-the-apps-script-web-app)
22. [Configuring Gmail Time Triggers](#22-configuring-gmail-time-triggers)
23. [Running & Testing the Complete Project](#23-running--testing-the-complete-project)
24. [GitHub Actions CI Workflow](#24-github-actions-ci-workflow)
25. [Deployment Notes (Local Tunnel vs. Cloud Hosting)](#25-deployment-notes-local-tunnel-vs-cloud-hosting)
26. [Troubleshooting Common Errors](#26-troubleshooting-common-errors)
27. [Current Limitations & Future Improvements](#27-current-limitations--future-improvements)
28. [Contributors & Acknowledgements](#28-contributors--acknowledgements)

---

## 1. Problem Statement & Motivation

Support teams often spend substantial manual effort reading unstructured complaint emails, figuring out whether the issue concerns a **service delivery failure** or a **physical product defect**, checking purchase records, and drafting policy-compliant responses.

**Cura** automates the repetitive triage and drafting stages while keeping humans firmly in control of decisions:
- **ML handles classification** (`Service` vs. `Product`), leaving LLMs out of routing decisions.
- **Google Sheets** acts as an auditable, zero-infrastructure registry and ticket database.
- **Gemini** drafts policy-grounded responses using separate specialist prompts—without ever authorizing refunds or shipments on its own.
- **Managers and customers** finalize decisions through single-use tokenized confirmation pages.

---

## 2. Key Features

- **Genuinely Trained 2-Class ML Model:** Scikit-learn `TfidfVectorizer` (unigrams + bigrams) + balanced `LogisticRegression` trained on `complaints.csv`.
- **Hybrid Classification:** Deterministic `PID-<digits>` detection first, ML fallback second, with automatic `Manual Review` flagging below `0.60` confidence.
- **Zero-Leakage Preprocessing:** Strips `PID-\d+` identifiers before TF-IDF vectorization so the model learns complaint language rather than memorizing IDs.
- **Product Ownership Verification:** Matches extracted PIDs and sender email addresses against `Product_Registry`, checks return-window and warranty dates, and prevents unverified claims.
- **Rate-Limited Gemini Specialist Prompts:** Separate `Service` and `Product` prompts returning validated 5-key JSON (`gemini-3.5-flash-lite`, temperature `0.2`, `LockService` quota cap).
- **Safe Email Automation & Web App:** `CURA_PROCESSED` label deduplication, `DRY_RUN` safety mode, `GET` confirmation screens + `POST` state transitions, and a live HTML dashboard (`Dashboard.html`).

---

## 3. System Architecture

```mermaid
flowchart TB
    Gmail["Customer Email (Gmail Inbox)"] -->|"processNewEmails() Trigger"| CodeGS["Google Apps Script (script/Code.gs)"]
    CodeGS -->|"POST /predict + X-Cura-Secret"| Tunnel["HTTPS Tunnel (cloudflared)"]
    Tunnel --> FastAPI["FastAPI Inference API (app.py)"]
    FastAPI --> Model["Saved Model Bundle (cura_model.joblib)"]
    FastAPI -->|"Category, Confidence, PID, ManualReview"| CodeGS

    CodeGS <-->|"Read Registry & Policies"| Sheets["Google Sheets (4 Tabs)"]
    CodeGS -->|"1 Specialist Call"| GeminiGS["Gemini Client & Rate Limiter (script/Gemini.gs)"]
    GeminiGS -->|"Structured JSON"| GeminiAPI["Gemini API (gemini-3.5-flash-lite)"]

    CodeGS -->|"Write Ticket + UUID Action_Token"| Tickets["Tickets Tab"]
    CodeGS -->|"Service Approval Email"| Manager["Customer Care Manager"]
    CodeGS -->|"Product Resolution / Proof Email"| Customer["Customer"]

    Manager -->|"GET Confirmation -> POST Decision"| WebApp["Apps Script Web App (doGet / doPost)"]
    Customer -->|"GET Confirmation -> POST Decision"| WebApp
    WebApp -->|"LockService + Single-Use Token"| Tickets
    Browser["Staff Browser"] -->|"GET Web App URL"| Dash["Ticket Dashboard (script/Dashboard.html)"]
    Dash <-->|"google.script.run (No Secrets/Tokens)"| CodeGS
```

---

## 4. Technology Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **ML Training & Inference** | Python 3.12, `scikit-learn`, `pandas`, `joblib` | Dataset loading, TF-IDF + Logistic Regression training, artifact serialization |
| **Inference API** | `fastapi`, `uvicorn`, `pydantic` | `/health` and `/predict` endpoints, request validation, `X-Cura-Secret` auth |
| **LLM Resolution Drafting** | Gemini API (`gemini-3.5-flash-lite`) | Policy-grounded JSON summary & customer response drafting |
| **Workflow & Email** | Google Apps Script (`GmailApp`, `UrlFetchApp`, `LockService`) | Inbox polling, orchestration, Web App endpoints, rate limiting |
| **Database** | Google Sheets (`SpreadsheetApp`) | `Tickets`, `Product_Registry`, `Resolution_Policies`, `Configuration` |
| **Dashboard UI** | Apps Script `HtmlService` (HTML/CSS/JS) | KPI summary cards, filters, ticket table, detail inspector |
| **CI** | GitHub Actions (`ubuntu-latest`, Python 3.12) | Essential file checks, syntax validation, unit & API tests |

---

## 5. Project Folder Structure

```text
Cura/
├── .github/
│   └── workflows/
│       └── ci.yml              # Automated GitHub Actions CI checks
├── script/
│   ├── Code.gs                 # Gmail polling, ML client, PID check, Sheets DB, Web App
│   ├── Gemini.gs               # Rate-limited Gemini REST client & 2 specialist prompts
│   └── Dashboard.html          # Ticket management dashboard UI
├── tests/
│   └── test_cura.py            # Automated unit & FastAPI verification tests
├── .env.example                # Placeholder environment variable template
├── .gitignore                  # Excludes .venv, __pycache__, .env, keys, logs
├── app.py                      # FastAPI service (/health, protected /predict)
├── train.py                    # Training, evaluation & hybrid classification logic
├── complaints.csv              # 400 balanced synthetic complaints (complaint_text, category)
├── cura_model.joblib           # Serialized TF-IDF + LogisticRegression bundle (v1.0.0)
├── requirements.txt            # Python dependencies
├── MLOPS_ARCHITECTURE.md       # MLOps lifecycle & Mermaid flowcharts
├── STARTUP_GUIDE.md            # Concise PowerShell startup commands
└── README.md                   # Complete project documentation
```

---

## 6. End-to-End Workflow

1. A customer sends a complaint email to the monitored Gmail inbox.
2. `processNewEmails()` searches `in:inbox -label:CURA_PROCESSED -from:me` (up to `5` threads per run).
3. `Code.gs` calls FastAPI `POST /predict` with the `X-Cura-Secret` header.
4. `app.py` checks for `PID-<digits>` first; if absent, runs the TF-IDF + Logistic Regression model.
5. If the ML API is unreachable or ML confidence is `< 0.60`, Cura creates a `Manual Review` ticket without calling Gemini and alerts the manager.
6. For `Service` tickets, `Gemini.gs` drafts a resolution using `Service` policies, saves status `Pending Manager Approval`, and emails the manager **ACCEPT** / **REJECT** links.
7. For `Product` tickets, `Code.gs` verifies `PID` and sender email against `Product_Registry`, calls the `Product` specialist in `Gemini.gs`, and either requests proof of purchase (`Manual Review`) or emails the customer **Accept Resolution** / **Escalate Complaint** links (`Pending`).
8. `Code.gs` labels the Gmail thread `CURA_PROCESSED` so it is never processed twice.
9. Staff monitor all tickets and decision history in `Dashboard.html`.

---

## 7. ML Pipeline Explanation

### Dataset (`complaints.csv`)
- Two-column CSV (`complaint_text`, `category`) containing **400 balanced synthetic examples**: **200 `Service`** and **200 `Product`**.
- Covers varied formal, informal, short, and typo-containing complaints across missed appointments, incomplete work, delays, poor quality, defects, transit damage, wrong deliveries, missing parts, and returns.

### Data Preprocessing (`clean_text` in `train.py`)
1. Strips `PID-\d+` identifiers (`PID_PATTERN.sub(" ", text)`) so the classifier **cannot memorize product IDs**.
2. Lowercases all text.
3. Strips URLs (`https?://...`, `www....`) and non-alphanumeric punctuation, collapsing repeated spaces.

### TF-IDF Vectorization & Logistic Regression
- `TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=0.95, sublinear_tf=True)` captures both individual keywords and two-word phrases (e.g., `"missed appointment"`, `"wrong item"`).
- `LogisticRegression(C=1.0, max_iter=1000, class_weight="balanced", random_state=42)` provides fast, calibrated probability estimates (`predict_proba`).

### Training, Evaluation & Artifact Saving (`train.py`)
- Uses a reproducible **80/20 stratified split** (`RANDOM_SEED = 42`: 320 train / 80 test).
- Prints accuracy, macro precision, macro recall, macro F1-score, confusion matrix, and per-class report.
- Saves a single dictionary bundle to `cura_model.joblib` containing:
  - `pipeline`: fitted `Pipeline(["tfidf", "clf"])`
  - `model_version`: `"1.0.0"`
  - `categories`: `["Service", "Product"]`
  - `confidence_threshold`: `0.60`
  - `trained_at`, `metrics`, and synthetic data disclaimer

### Confidence Threshold & Manual Review
- When `classification_method == "ML_MODEL"` and `confidence < 0.60`, `needs_manual_review` is set to `true`. Apps Script skips Gemini and routes the ticket directly to `Manual Review`.

---

## 8. Hybrid Classification & Verification Logic

```mermaid
flowchart TD
    In["Incoming Email (subject + body)"] --> HasPID{"PID-XXXX present?"}
    HasPID -->|"Yes"| Rule["Category: Product | Method: PID_DETECTED | Confidence: 1.0 (Rule-Based)"]
    HasPID -->|"No"| Clean["clean_text() strips PIDs & noise"]
    Clean --> ML["TF-IDF + LogisticRegression predict_proba()"]
    ML --> Gate{"Confidence >= 0.60?"}
    Gate -->|"No"| ManRev["needs_manual_review = true -> Manual Review"]
    Gate -->|"Yes"| Cat{"Category?"}
    Cat -->|"Service"| Svc["Service Workflow (Manager Approval)"]
    Rule --> Verify["Verify PID & Sender Email in Product_Registry"]
    Cat -->|"Product"| Verify
    Verify --> VState{"Verification_Status?"}
    VState -->|"Verified / Return Window Expired"| CustFlow["Product Resolution Email (Pending)"]
    VState -->|"Missing PID / Invalid PID / Ownership Mismatch"| Proof["Request Proof of Purchase (Manual Review)"]
```

- **PID Detection (`PID_DETECTED`):** A `PID-<digits>` match routes immediately to `Product` (`confidence: 1.0` with `classification_note` explicitly stating it is rule-based, **not** an ML probability).
- **Product Ownership Verification (`verifyProductPid_`):** Existence of a PID does **not** prove ownership. `Code.gs` compares `Registered_Email` against the sender's email (case-insensitively) and checks `Purchase_Date` against `Return_Window_Days` and `Warranty_Months`, returning one of:
  - `Verified`
  - `Invalid PID`
  - `Ownership Mismatch`
  - `Return Window Expired`
  - `Missing PID`
  - `Not Applicable` (for `Service` tickets)

---

## 9. FastAPI Endpoints & Examples

### `GET /health` *(No authentication required)*

**Response (`200 OK`):**
```json
{
  "status": "ok",
  "model_loaded": true,
  "model_version": "1.0.0",
  "confidence_threshold": 0.6
}
```

### `POST /predict` *(Requires `X-Cura-Secret` header)*

**Request:**
```json
{
  "subject": "Broken scroll wheel PID-1001",
  "body": "My wireless mouse PID-1001 scroll wheel stopped working."
}
```

**Response (`200 OK` — PID Detected):**
```json
{
  "category": "Product",
  "confidence": 1.0,
  "classification_method": "PID_DETECTED",
  "pid": "PID-1001",
  "needs_manual_review": false,
  "model_version": "1.0.0",
  "classification_note": "Rule-based PID detection (not an ML probability). Verify ownership in Sheets."
}
```

**Response (`200 OK` — ML Fallback):**
```json
{
  "category": "Service",
  "confidence": 0.8316,
  "classification_method": "ML_MODEL",
  "pid": null,
  "needs_manual_review": false,
  "model_version": "1.0.0",
  "classification_note": "TF-IDF + Logistic Regression predicted probability."
}
```

**Error Responses:**
- `401 Unauthorized`: Missing or incorrect `X-Cura-Secret` header.
- `422 Unprocessable Entity`: Both `subject` and `body` are empty/whitespace, or malformed JSON.
- `503 Service Unavailable`: `ML_API_SECRET` environment variable is unset or model is unloaded.

---

## 10. Gemini API Integration

Implemented in [script/Gemini.gs](script/Gemini.gs):
- **Not a classifier:** Gemini never decides `Service` vs. `Product`.
- **Two Separate Specialist Prompts:**
  - `buildServiceSpecialistPrompt_()` — drafts a manager-ready response grounded in `Service` policies.
  - `buildProductSpecialistPrompt_()` — uses `PID`, `Verification_Status`, `Product_Registry` details, and `Product` policies. If verification is not `Verified`, Gemini is explicitly instructed **not** to confirm ownership or promise return/replacement eligibility, and never to claim refunds/replacements were executed.
- **Structured Output:** Calls `generateContent` with `temperature: 0.2`, `maxOutputTokens: 600`, `responseMimeType: "application/json"`, and validates all 5 required non-empty fields:
  ```json
  {
    "summary": "...",
    "proposed_resolution": "...",
    "customer_response": "...",
    "next_action": "...",
    "reason": "..."
  }
  ```
- **Free-Tier Safeguards:**
  - Default model `gemini-3.5-flash-lite` (configurable via `GEMINI_MODEL`).
  - Rolling application rate limiter (`GEMINI_MAX_PER_MINUTE=8`, `GEMINI_MAX_PER_DAY=100`) synchronized with `LockService`.
  - Max 2 exponential-backoff retries on `429`/`5xx` errors; permanent `400`/`401`/`403`/`404` errors fail fast without retrying or switching to Pro models.

---

## 11. Google Apps Script Orchestration

The Apps Script layer consists of three files in [script/](script/):
- [script/Code.gs](script/Code.gs):
  - `setupCura()` & `prepareFreshDemo()`: Idempotently initializes all 4 tabs, formats headers/filters, seeds demo records/policies, and creates the `CURA_PROCESSED` Gmail label.
  - `processNewEmails()`: Acquires `LockService`, reads up to 5 unprocessed inbox threads (`in:inbox -label:CURA_PROCESSED -from:me`), excludes self-sent messages, calls `/predict`, runs PID verification + Gemini, creates rows in `Tickets`, sends emails (unless `DRY_RUN`), and applies `CURA_PROCESSED`.
  - `doGet(e)` / `doPost(e)`: Serves `Dashboard.html` or renders escaped HTML confirmation forms on `GET` and executes token-verified state changes inside `LockService` on `POST`.
  - `getDashboardData()`: Returns ticket KPIs and rows to `Dashboard.html` while stripping `Action_Token`.
- [script/Gemini.gs](script/Gemini.gs): Rate limiter, specialist prompts, structured JSON validation, plus `listAvailableGeminiModels()` and `testGeminiConnection()` diagnostics.
- [script/Dashboard.html](script/Dashboard.html): Single-page ticket management dashboard with status/category filters and click-to-inspect details.

---

## 12. Google Sheets Database Structure

`setupCura()` creates four tabs automatically (using `SPREADSHEET_ID` from Script Properties):

| Tab | Purpose | Columns |
| :--- | :--- | :--- |
| **`Tickets`** | Master ticket store & state | `Ticket_ID`, `Received_At`, `Customer_Email`, `Email_Subject`, `Complaint_Body`, `Complaint_Category`, `Classification_Method`, `ML_Confidence`, `PID`, `Verification_Status`, `Gemini_Summary`, `Proposed_Resolution`, `Manager_Decision`, `Manager_Notes`, `Customer_Decision`, `Ticket_Status`, `Action_Token`, `Created_At`, `Last_Updated` |
| **`Product_Registry`** | Demo product ownership DB (`PID-1001`..`PID-1004`) | `PID`, `Product_Name`, `Registered_Email`, `Purchase_Date`, `Return_Window_Days`, `Warranty_Months`, `Applicable_Policy` |
| **`Resolution_Policies`** | Policy rules for Service & Product prompts | `Category`, `Policy_Name`, `Policy_Content`, `Resolution_Guidelines` |
| **`Configuration`** | Non-secret settings | `Setting_Key`, `Setting_Value`, `Description` |

---

## 13. Service & Product Workflows

- **Service Workflow:**
  1. Classified as `Service` (`ML_MODEL` with confidence `>= 0.60`).
  2. Gemini Service specialist generates summary + customer draft from `Resolution_Policies`.
  3. Ticket saved with `Ticket_Status = Pending Manager Approval` and a UUID `Action_Token`.
  4. Manager receives an email with tokenized **ACCEPT & SEND** and **REJECT & WRITE CUSTOM REPLY** links.
- **Product Workflow:**
  1. Classified as `Product` (`PID_DETECTED` or `ML_MODEL`).
  2. `verifyProductPid_()` checks `Product_Registry` for PID existence, sender email match, return window, and warranty.
  3. Gemini Product specialist generates a policy-grounded response respecting `Verification_Status`.
  4. If ownership fails (`Missing PID`, `Invalid PID`, `Ownership Mismatch`), ticket enters `Manual Review` and requests proof of purchase.
  5. If ownership is verified (`Verified` or `Return Window Expired`), ticket enters `Pending` and customer receives **Accept Resolution** and **Escalate Complaint** links.

---

## 14. Manager & Customer Approval Workflows

All email buttons open a `doGet(e)` **confirmation form** first and mutate state only when the user submits `doPost(e)`:
- **Manager `ACCEPT`:** Marks `Manager_Decision = Accepted`, `Ticket_Status = Resolved`, invalidates `Action_Token` (`"USED"`), and emails the approved response to the customer.
- **Manager `REJECT`:** Requires `managerNotes` (rejection reason or custom response), marks `Manager_Decision = Rejected`, `Ticket_Status = Resolved`, invalidates `Action_Token`, and emails the manager's custom response to the customer.
- **Customer `Accept`:** Marks `Customer_Decision = Accepted`, `Ticket_Status = Resolved`, and invalidates `Action_Token`.
- **Customer `Escalate`:** Marks `Customer_Decision = Escalated`, `Ticket_Status = Escalated`, invalidates `Action_Token`, and emails an escalation summary to `MANAGER_EMAIL`.

---

## 15. Security Mechanisms & Safeguards

- **API Authentication:** `/predict` requires `X-Cura-Secret`, verified with constant-time `secrets.compare_digest()` against `ML_API_SECRET`.
- **Header-Based Gemini Auth:** `GEMINI_API_KEY` is passed in the `x-goog-api-key` header, never in query parameters or logs.
- **Zero Secrets in Sheets/Browser:** All credentials (`GEMINI_API_KEY`, `ML_API_SECRET`, `SPREADSHEET_ID`, `WEB_APP_URL`) stay in Apps Script **Script Properties**; `getDashboardData()` strips `Action_Token` before returning data to `Dashboard.html`.
- **No `GET` State Mutations:** Email prefetchers/scanners hitting `GET` links only view a confirmation page; state updates happen only on `POST`.
- **Single-Use Tokens & Concurrency Locks:** `Utilities.getUuid()` tokens are checked with `constantTimeEquals_()`, guarded by `LockService.getScriptLock()`, and marked `"USED"` on completion to block replays or conflicting clicks.
- **XSS Escaping:** Both `Code.gs` (`escapeHtml_()`) and `Dashboard.html` (`escapeHtml()`) escape untrusted email text before HTML rendering.
- **Safe Cleanup Mode (`DRY_RUN`):** `DRY_RUN = true` suppresses outgoing emails and `processNewEmails()` runs during setup/cleanup.

---

## 16. Installation & Setup Instructions

```powershell
# 1. Clone the repository
git clone https://github.com/amogh4414/Cura.git
cd Cura

# 2. Create and activate a Python 3.12 virtual environment
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# 3. Install dependencies
pip install -r requirements.txt
```

---

## 17. Environment Variables & Script Properties

### Local Python Environment (`.env.example`)
Copy `.env.example` or set directly in PowerShell:
```powershell
$env:ML_API_SECRET = "replace-with-a-strong-random-secret"
```

### Google Apps Script -> Project Settings -> Script Properties

| Key | Description |
| :--- | :--- |
| `SPREADSHEET_ID` | Google Sheet ID from `https://docs.google.com/spreadsheets/d/<ID>/edit` |
| `WEB_APP_URL` | Deployed Apps Script Web App `/exec` URL |
| `GEMINI_API_KEY` | Google AI Studio API key |
| `GEMINI_MODEL` | Lightweight model ID (default: `gemini-3.5-flash-lite`) |
| `GEMINI_MAX_PER_MINUTE` | Application rate limit per minute (default: `8`) |
| `GEMINI_MAX_PER_DAY` | Application rate limit per day (default: `100`) |
| `ML_API_URL` | Public HTTPS `/predict` URL (e.g., `https://<tunnel>.trycloudflare.com/predict`) |
| `ML_API_SECRET` | Must match `$env:ML_API_SECRET` on the FastAPI server |
| `MANAGER_EMAIL` | Customer Care Manager email address |
| `DRY_RUN` | `"true"` during cleanup/testing; `"false"` for live email sending |

---

## 18. Training the Model

`cura_model.joblib` is already included in the repository. To retrain from `complaints.csv`:

```powershell
python train.py
```

This loads `complaints.csv`, performs the stratified 80/20 split, prints metrics and confusion matrix, and writes `cura_model.joblib`.

---

## 19. Starting the FastAPI Server & Tunnel

See [STARTUP_GUIDE.md](STARTUP_GUIDE.md) for copy-paste commands. Summary:

```powershell
# Terminal 1
.\.venv\Scripts\Activate.ps1
$env:ML_API_SECRET = "your-strong-random-secret"
uvicorn app:app --host 127.0.0.1 --port 8000

# Terminal 2 (expose localhost to Google Apps Script)
cloudflared tunnel --url http://127.0.0.1:8000
```

Update `ML_API_URL` in Apps Script Properties with `<tunnel-url>/predict`.

---

## 20. Configuring Google Apps Script

1. Create a Google Sheet and note its `SPREADSHEET_ID` from the URL.
2. Open **Extensions -> Apps Script** (or a standalone script project).
3. Paste:
   - [script/Code.gs](script/Code.gs) into `Code.gs`
   - [script/Gemini.gs](script/Gemini.gs) into `Gemini.gs`
   - [script/Dashboard.html](script/Dashboard.html) into `Dashboard.html`
4. Add all required **Script Properties** in **Project Settings**.
5. Run **`setupCura`** (or **`prepareFreshDemo`** to reset `Tickets` and seed fresh demo data) and authorize Gmail/Sheets/UrlFetch permissions.

---

## 21. Deploying the Apps Script Web App

1. In Apps Script, click **Deploy -> New deployment -> Web app**.
2. Set **Execute as:** `Me` and **Who has access:** `Anyone` *(required for external customer links)*.
3. Copy the `/exec` URL and save it as `WEB_APP_URL` in **Script Properties**.
4. Whenever you edit Apps Script code later, deploy a **New version** under **Deploy -> Manage deployments -> Edit**.

---

## 22. Configuring Gmail Time Triggers

Run **`installCuraTrigger`** once in the Apps Script editor. It checks `ScriptApp.getProjectTriggers()` to prevent duplicates and creates a **5-minute time-driven trigger** for `processNewEmails()`.

*(Delete the trigger in the **Triggers** tab and set `DRY_RUN = "true"` when finished demoing.)*

---

## 23. Running & Testing the Complete Project

1. **Local Automated Tests:**
   ```powershell
   python -m unittest discover -s tests -v
   ```
2. **Apps Script Diagnostics (with `DRY_RUN = "true"`):**
   - Run `prepareFreshDemo()` -> verifies 4 tabs populated, 0 emails sent.
   - Run `testMlApiConnection()` -> verifies `/health` `200` and `/predict` `ok: true`.
   - Run `listAvailableGeminiModels()` & `testGeminiConnection()` -> verifies `gemini-3.5-flash-lite` quota and JSON schema.
3. **End-to-End Email Demo (set `DRY_RUN = "false"`):**
   - Send a `Service` email (no PID), a verified `Product` email (`PID-1001` matching `Registered_Email`), an invalid PID email (`PID-9999`), and a missing PID product email from a test sender.
   - Run `processNewEmails()`, test manager **ACCEPT/REJECT** and customer **Accept/Escalate** flows, replay a used link to confirm token invalidation, and verify updates on `Dashboard.html`.

---

## 24. GitHub Actions CI Workflow

Defined in [.github/workflows/ci.yml](.github/workflows/ci.yml), running on pushes and pull requests to `main`:
1. Verifies all essential files (`train.py`, `app.py`, `complaints.csv`, `cura_model.joblib`, `requirements.txt`, docs, and `script/*`) exist.
2. Installs dependencies from `requirements.txt` on Python 3.12.
3. Checks Python syntax (`python -m py_compile`).
4. Verifies `cura_model.joblib` loads cleanly via `load_model_bundle()`.
5. Runs `python -m unittest discover -s tests -v`.

---

## 25. Deployment Notes (Local Tunnel vs. Cloud Hosting)

- **Current Prototype Setup:** Uses a local FastAPI server exposed via `cloudflared tunnel --url http://127.0.0.1:8000` so Google Apps Script can reach `/predict` without cloud provisioning.
- **Render / Cloud Hosting (Not Included):** No `render.yaml` or cloud deployment config is included in this repository. If you later deploy `app.py` to Render or a similar PaaS, use start command `uvicorn app:app --host 0.0.0.0 --port $PORT`, configure the `ML_API_SECRET` environment variable in the host dashboard, and update `ML_API_URL` in Apps Script Properties.

---

## 26. Troubleshooting Common Errors

| Issue | Cause & Resolution |
| :--- | :--- |
| `401 Unauthorized` on `/predict` | `X-Cura-Secret` header does not match `$env:ML_API_SECRET`. Verify both match. |
| `503 Service Unavailable` on `/predict` | `$env:ML_API_SECRET` is not set in the terminal running `uvicorn`. |
| `SPREADSHEET_ID is missing` | Add `SPREADSHEET_ID` under Apps Script **Project Settings -> Script Properties**. |
| `WEB_APP_URL is missing` | Deploy the Web App and save its `/exec` URL in Script Property `WEB_APP_URL`. |
| `ML API unreachable` in Apps Script | Restart `cloudflared` and update `ML_API_URL` with the new tunnel URL + `/predict`. |
| Gemini `404` or `429` errors | Run `listAvailableGeminiModels()` to confirm `GEMINI_MODEL` access; adjust `GEMINI_MAX_PER_MINUTE`/`DAY` if hitting free-tier quotas. |
| `processNewEmails()` logs `DRY_RUN` skipped | Set Script Property `DRY_RUN` to `"false"` (or update `const DRY_RUN` in `Code.gs`). |

---

## 27. Current Limitations & Future Improvements

- **Synthetic Training Data:** `complaints.csv` contains 400 synthetic examples for academic demonstration; reported test metrics (`1.0000` on the 80-row synthetic holdout) verify pipeline behavior and **do not establish real-world production accuracy**.
- **Tunnel Dependency:** `cloudflared` Quick Tunnel URLs change on every restart unless FastAPI is hosted on a persistent server.
- **Sheets Scalability:** Google Sheets works well for prototype volume; high-volume production would require migrating to PostgreSQL/Firestore and adding real customer/manager authentication (e.g., OAuth/SSO).
- **Future Improvements:** Retraining on real anonymized support tickets, adding MLflow experiment tracking, and integrating real order/refund APIs instead of manual approval placeholders.

---

## 28. Contributors & Acknowledgements

- Built as a **Cura** MLOps + Google Apps Script academic prototype project.
- Repository: [https://github.com/amogh4414/Cura](https://github.com/amogh4414/Cura)
