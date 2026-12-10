# Cura — MLOps Architecture, Structure & Flowcharts

**Cura** is a two-class (`Service` vs `Product`) customer complaint triage and resolution system combining a genuinely trained **Scikit-learn ML classifier (FastAPI)**, **Google Sheets**, **Gmail / Google Apps Script**, and the **Gemini API** (`gemini-3.5-flash-lite`).

---

## 1. Project Structure

```text
mllab/
├── complaints.csv          # Separated 2-column dataset (complaint_text, category: 200 Service / 200 Product)
├── train.py                # Offline MLOps pipeline: load CSV -> clean -> split -> train -> evaluate -> save bundle
├── cura_model.joblib       # Versioned artifact bundle (TF-IDF + LogisticRegression + metadata)
├── app.py                  # FastAPI inference service (/health, protected /predict)
├── requirements.txt        # Minimal Python dependencies
├── STARTUP_GUIDE.md        # Step-by-step startup and live demo instructions
├── MLOPS_ARCHITECTURE.md   # Architecture, MLOps lifecycle, and flowcharts (this file)
└── script/                 # Google Apps Script & Dashboard frontend
    ├── Code.gs             # Gmail polling, ML client, PID verification, Sheets DB, Web App & token security
    ├── Gemini.gs           # Free-tier rate limiter + 2 specialist prompts (Service & Product)
    └── Dashboard.html      # Ticket management UI (KPIs, filters, XSS-safe detail viewer)
```

---

## 2. How MLOps Works in Cura

Cura implements a clean, lightweight end-to-end MLOps lifecycle without overengineering:

1. **Data Separation (`complaints.csv`)**
   - Training examples live outside Python source code in a two-column CSV (`complaint_text`, `category`), balanced evenly (`200 Service`, `200 Product`).
2. **Preprocessing & Data Leakage Prevention (`clean_text`)**
   - `PID-\d+` identifiers are stripped before TF-IDF vectorization so the ML model learns **complaint language** instead of memorizing product IDs.
3. **Reproducible Training & Stratified Split (`train.py`)**
   - Fixed `RANDOM_SEED = 42` and `stratify=y` (80% train / 20% test -> 320 train / 80 test) ensure repeatable metrics.
   - A single Scikit-learn `Pipeline` chains `TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_df=0.95, sublinear_tf=True)` with `LogisticRegression(C=1.0, class_weight="balanced")`.
4. **Evaluation & Artifact Versioning (`cura_model.joblib`)**
   - Evaluates held-out test accuracy, macro precision, macro recall, macro F1-score, and confusion matrix.
   - Serializes the fitted `Pipeline` together with `model_version` (`1.0.0`), `confidence_threshold` (`0.60`), `trained_at`, and evaluation `metrics` into one `joblib` bundle.
   - *Limitation:* Because `complaints.csv` is synthetic prototype data, high test metrics verify pipeline behavior and **do not establish real-world production accuracy**.
5. **Startup-Only Model Serving (`app.py`)**
   - FastAPI's `lifespan` loads `cura_model.joblib` into memory **once** at server startup (never retrains per request).
   - Pydantic (`ComplaintRequest`) rejects empty inputs before inference; `X-Cura-Secret` header authentication uses `secrets.compare_digest()` against `ML_API_SECRET`.
6. **Hybrid Decision Gate & Human-in-the-Loop Feedback**
   - **Rule first (`PID_DETECTED`):** If `PID-<digits>` appears, classify as `Product` immediately (`confidence = 1.0`, explicitly labeled rule-based—not an ML probability) and verify ownership in `Product_Registry`.
   - **ML fallback (`ML_MODEL`):** Predicts `Service` or `Product` from cleaned text. Predictions below `0.60` confidence automatically bypass Gemini and route to **`Manual Review`** for human triage.

---

## 3. End-to-End System Architecture

```mermaid
flowchart TB
    Gmail["Customer Email (Gmail Inbox)"] -->|"Time Trigger or Manual Run"| GAS["Apps Script Orchestrator (Code.gs)"]
    GAS -->|"1. POST /predict + X-Cura-Secret"| Tunnel["HTTPS Tunnel (cloudflared)"]
    Tunnel --> FastAPI["FastAPI Inference API (app.py)"]
    FastAPI --> Model["Loaded Bundle (cura_model.joblib)"]
    FastAPI -->|"2. Category, Confidence, PID, ManualReview"| GAS

    GAS <-->|"3. Lookup PID & Policies"| Sheets["Google Sheets DB (Product_Registry & Resolution_Policies)"]
    GAS -->|"4. Rate-Limited Specialist Call"| GeminiJS["Gemini Client (Gemini.gs)"]
    GeminiJS -->|"5. Structured JSON Resolution"| GeminiAPI["Gemini API (gemini-3.5-flash-lite)"]

    GAS -->|"6. Write Ticket + Single-Use UUID Token"| Tickets["Google Sheets (Tickets Tab)"]
    GAS -->|"7a. Service -> Approval Email"| Manager["Customer Care Manager"]
    GAS -->|"7b. Product -> Resolution or Proof Email"| Customer["Customer"]

    Manager -->|"Click ACCEPT or REJECT Link"| WebApp["Apps Script Web App (doGet Confirmation -> doPost Update)"]
    Customer -->|"Click Accept or Escalate Link"| WebApp
    WebApp -->|"LockService + Single-Use Token Check"| Tickets
    Staff["Support Staff Browser"] -->|"GET Web App URL"| Dashboard["Ticket Dashboard (Dashboard.html)"]
    Dashboard <-->|"google.script.run (No Tokens/Keys)"| GAS
```

---

## 4. MLOps Training & Serving Pipeline

```mermaid
flowchart LR
    CSV["complaints.csv (400 Balanced Rows)"] --> Load["load_dataset()"]
    Load --> Clean["clean_text() (Strip PIDs, Lowercase, Normalize)"]
    Clean --> Split["Stratified 80/20 Split (Seed = 42)"]
    Split --> Train["Fit Pipeline (TF-IDF 1-2 grams + LogisticRegression)"]
    Train --> Eval["Evaluate (Accuracy, Macro P/R/F1, Confusion Matrix)"]
    Eval --> Save["Save Bundle (cura_model.joblib)"]
    Save --> Startup["FastAPI lifespan() Loads Bundle Once"]
    Startup --> Auth["Verify X-Cura-Secret Header"]
    Auth --> Infer["classify_complaint() -> PredictResponse JSON"]
```

---

## 5. Complaint Classification & Resolution Flowchart

```mermaid
flowchart TD
    Start["New Unprocessed Email (-label:CURA_PROCESSED)"] --> CallML["Call FastAPI /predict"]
    CallML --> APIOk{"ML API Reachable?"}
    APIOk -->|"No"| ErrTicket["Save Ticket Status = Manual Review + Alert Manager"]

    APIOk -->|"Yes"| CheckPID{"PID-XXXX Found?"}
    CheckPID -->|"Yes"| RuleProd["Category = Product (Method = PID_DETECTED)"]
    CheckPID -->|"No"| MLModel["Run Logistic Regression (Method = ML_MODEL)"]

    MLModel --> ConfCheck{"Confidence >= 0.60?"}
    ConfCheck -->|"No"| LowConf["Skip Gemini -> Status = Manual Review + Alert Manager"]
    ConfCheck -->|"Yes"| Branch{"Predicted Category?"}
    RuleProd --> Branch

    Branch -->|"Service"| GemSvc["Call Gemini Service Specialist (1 Call)"]
    GemSvc --> SvcTicket["Save Ticket Status = Pending Manager Approval"]
    SvcTicket --> EmailMgr["Email Manager (ACCEPT / REJECT Links)"]
    EmailMgr --> MgrChoice{"Manager Decision via POST"}
    MgrChoice -->|"ACCEPT"| SendApp["Send Gemini Resolution to Customer -> Resolved"]
    MgrChoice -->|"REJECT"| SendCustom["Send Manager Custom Reply to Customer -> Resolved"]

    Branch -->|"Product"| VerifyPID["Verify PID & Sender Email in Product_Registry"]
    VerifyPID --> GemProd["Call Gemini Product Specialist (1 Call)"]
    GemProd --> OwnCheck{"Verification Status?"}
    OwnCheck -->|"Missing / Invalid / Mismatch"| ProofFlow["Status = Manual Review -> Request Proof of Purchase"]
    OwnCheck -->|"Verified / Return Window Expired"| CustEmail["Status = Pending -> Email Customer (Accept / Escalate)"]
    CustEmail --> CustChoice{"Customer Decision via POST"}
    CustChoice -->|"Accept"| CustRes["Update Status = Resolved"]
    CustChoice -->|"Escalate"| CustEsc["Update Status = Escalated + Notify Manager"]
```

---

## 6. Security & Decision Sequence

```mermaid
sequenceDiagram
    participant C as Customer
    participant G as Gmail & Code.gs
    participant ML as FastAPI (app.py)
    participant S as Google Sheets
    participant AI as Gemini API
    participant M as Manager

    C->>G: Sends complaint email
    G->>ML: POST /predict (X-Cura-Secret header)
    ML-->>G: category, confidence, pid, needs_manual_review
    G->>S: Read Resolution_Policies (+ Product_Registry if Product)
    G->>AI: Check LockService rate limit -> 1 Specialist JSON call
    AI-->>G: summary, proposed_resolution, customer_response, next_action, reason
    G->>S: Save ticket with single-use Action_Token (UUID)
    G->>G: Apply CURA_PROCESSED label

    alt Service Complaint
        G->>M: Email ACCEPT / REJECT tokenized links
        M->>G: GET link -> renders HTML confirmation form (no state change)
        M->>G: POST decision -> LockService validates token & manager email
        G->>S: Mark Manager_Decision, Ticket_Status = Resolved, Action_Token = USED
        G->>C: Email approved or custom resolution
    else Verified Product Complaint
        G->>C: Email proposed resolution with Accept / Escalate links
        C->>G: GET link -> renders confirmation page -> POST decision
        G->>S: LockService validates token -> Resolved or Escalated (Action_Token = USED)
        opt Customer Escalated
            G->>M: Email escalation alert with complaint & proposed resolution
        end
    end
```

---

## 7. Security & Free-Tier Safeguards Summary

- **No GET state mutations:** All action links in emails open an HTML confirmation form on `GET` and perform state updates only on `POST` inside `LockService.getScriptLock()`, blocking email scanners from accidentally resolving or escalating tickets.
- **Single-use UUID tokens:** Every state change replaces `Action_Token` with `"USED"` so links cannot be replayed.
- **Secret isolation:** `GEMINI_API_KEY`, `ML_API_SECRET`, `SPREADSHEET_ID`, and `WEB_APP_URL` stay in **Apps Script Properties** (never stored in Google Sheets cells or sent to `Dashboard.html`).
- **Gemini free-tier rate limiter:** `Gemini.gs` enforces configurable per-minute (`8`) and daily (`100`) limits under `LockService`, uses `gemini-3.5-flash-lite` at `temperature: 0.2` capped at `600` output tokens, and limits transient `429`/`5xx` retries to at most 2 exponential-backoff attempts.
