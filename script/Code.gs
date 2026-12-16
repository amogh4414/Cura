/**
 * Cura - Code.gs
 * --------------
 * Main orchestrator for:
 *   1. setupCura()          - Idempotent initialization of 4 Sheets tabs + Gmail label
 *   2. installCuraTrigger() - Safe non-duplicate 5-minute Gmail trigger installer
 *   3. processNewEmails()   - Inbox polling -> FastAPI ML -> PID check -> Gemini -> Ticket + Email
 *   4. doGet(e) / doPost(e) - Dashboard HTML serving + confirmation pages + single-use token actions
 *   5. getDashboardData()   - Safe read-only data endpoint for Dashboard.html (strips Action_Token)
 */

const SHEET_NAMES = {
  TICKETS: "Tickets",
  REGISTRY: "Product_Registry",
  POLICIES: "Resolution_Policies",
  CONFIG: "Configuration"
};

const TICKET_HEADERS = [
  "Ticket_ID", "Received_At", "Customer_Email", "Email_Subject", "Complaint_Body",
  "Complaint_Category", "Classification_Method", "ML_Confidence", "PID",
  "Verification_Status", "Gemini_Summary", "Proposed_Resolution",
  "Manager_Decision", "Manager_Notes", "Customer_Decision",
  "Ticket_Status", "Action_Token", "Created_At", "Last_Updated"
];

const REGISTRY_HEADERS = [
  "PID", "Product_Name", "Registered_Email", "Purchase_Date",
  "Return_Window_Days", "Warranty_Months", "Applicable_Policy"
];

const POLICY_HEADERS = [
  "Category", "Policy_Name", "Policy_Content", "Resolution_Guidelines"
];

const CONFIG_HEADERS = [
  "Setting_Key", "Setting_Value", "Description"
];

const MAX_EMAILS_PER_RUN = 5;
const CUSTOMER_DRAFT_MARKER = "\n\n--- Draft Customer Response ---\n";
const DRY_RUN = true; // Keep true during cleanup/prep; set false (or Script Property DRY_RUN="false") for live emails

/**
 * Check whether dry-run mode is active. Script Property DRY_RUN overrides the default constant.
 */
function isDryRun_() {
  const prop = PropertiesService.getScriptProperties().getProperty("DRY_RUN");
  if (prop !== null && prop !== "") {
    return String(prop).trim().toLowerCase() === "true";
  }
  return DRY_RUN;
}

/**
 * Central email sender: logs instead of sending when DRY_RUN is enabled so cleanup/tests never spam users.
 */
function sendEmailSafely_(to, subject, body, options) {
  if (isDryRun_()) {
    Logger.log("[DRY_RUN] Email suppressed -> To: " + to + " | Subject: " + subject);
    return;
  }
  if (options) {
    GmailApp.sendEmail(to, subject, body, options);
  } else {
    GmailApp.sendEmail(to, subject, body);
  }
}

/* =========================================================================
 * 1. IDEMPOTENT SETUP & TRIGGER INSTALLATION HERE
 * ========================================================================= */

/**
 * Initialize all 4 Google Sheets tabs, demo records, policies, config keys,
 * formatting, filters, and the CURA_PROCESSED Gmail label.
 * Safe to run multiple times; preserves existing user data and tickets.
 */
function setupCura() {
  const ss = getCuraSpreadsheet_();

  const ticketsSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.TICKETS, TICKET_HEADERS);
  const registrySheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.REGISTRY, REGISTRY_HEADERS);
  const policiesSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.POLICIES, POLICY_HEADERS);
  const configSheet = ensureSheetWithHeaders_(ss, SHEET_NAMES.CONFIG, CONFIG_HEADERS);

  // Seed Product_Registry demo records (only if PID does not already exist)
  const demoProducts = getDemoProductRegistryRows_();
  seedMissingRows_(registrySheet, demoProducts, function (row) {
    return String(row[0] || "").trim().toUpperCase();
  });

  // Seed Resolution_Policies (only if Category|Policy_Name does not exist)
  const demoPolicies = getDemoPolicyRows_();
  seedMissingRows_(policiesSheet, demoPolicies, function (row) {
    return String(row[0] || "").trim() + "|" + String(row[1] || "").trim();
  });

  // Seed Configuration entries without storing API secrets
  const demoConfig = [
    ["MANAGER_EMAIL", "manager@example.com", "Customer care manager email for Service approvals and Product escalations (set real value in Script Properties too)."],
    ["GMAIL_LABEL", "CURA_PROCESSED", "Gmail label applied after an email is processed to avoid duplicates."],
    ["CONFIDENCE_THRESHOLD", "0.60", "Minimum ML confidence score before flagging a ticket for Manual Review."],
    ["GEMINI_MODEL", "gemini-3.5-flash-lite", "Lightweight Flash model name (override in Script Properties GEMINI_MODEL)."],
    ["ML_API_URL", "https://your-tunnel-url.trycloudflare.com/predict", "Public HTTPS FastAPI /predict URL (actual secret stays in Script Properties)."]
  ];
  seedMissingRows_(configSheet, demoConfig, function (row) {
    return String(row[0] || "").trim();
  });

  // Format headers, freeze row 1, enable filters
  [ticketsSheet, registrySheet, policiesSheet, configSheet].forEach(formatSheetHeaderAndFilter_);

  // Ensure Gmail processing label exists
  const labelName = getSetting_("GMAIL_LABEL", "CURA_PROCESSED");
  ensureGmailLabel_(labelName);

  Logger.log("setupCura() completed successfully. All 4 tabs and label '" + labelName + "' are ready.");
}

function getDemoProductRegistryRows_() {
  return [
    ["PID-1001", "Wireless Mouse", "customer1@example.com", "2026-11-20", 30, 12, "30-day return window from purchase date; 12-month hardware defect warranty."],
    ["PID-1002", "Mechanical Keyboard", "customer2@example.com", "2026-11-15", 30, 12, "30-day return window from purchase date; 12-month switch and PCB warranty."],
    ["PID-1003", "USB-C Hub", "customer3@example.com", "2026-10-01", 15, 6, "15-day return window from purchase date; 6-month manufacturing defect warranty."],
    ["PID-1004", "Noise-Cancelling Headphones", "customer4@example.com", "2026-11-28", 30, 12, "30-day return window from purchase date; 12-month audio hardware warranty."]
  ];
}

function getDemoPolicyRows_() {
  return [
    ["Service", "Delayed Service Policy", "If scheduled service delivery exceeds the promised timeline, apologize and offer expedited scheduling.", "Acknowledge the delay, provide a realistic next step, and submit for Customer Care Manager approval."],
    ["Service", "Incomplete Service Policy", "If a technician left work unfinished, the customer qualifies for a priority completion visit at no extra visit fee.", "Summarize unfinished items clearly and propose a priority completion visit pending manager approval."],
    ["Service", "Poor Service Quality Policy", "Reports of unprofessional conduct or sloppy workmanship require supervisor review and corrective follow-up.", "Acknowledge the quality concern objectively and propose a senior technician inspection for manager approval."],
    ["Service", "Missed Appointment Policy", "If a confirmed appointment window was missed without notice, offer priority rescheduling.", "Apologize for the missed slot, propose the earliest available reschedule, and await manager approval."],
    ["Product", "Defective Product Policy", "Verified products with hardware defects within return or warranty coverage qualify for replacement or return review.", "Check PID verification first. Recommend return/warranty inspection without claiming a refund or shipment is completed."],
    ["Product", "Damaged Product Policy", "Verified items damaged in transit qualify for replacement or return assessment after verification.", "Confirm PID ownership first, apologize for transit damage, and recommend a replacement or return review."],
    ["Product", "Incorrect Product Policy", "If the wrong product was delivered to a verified owner, arrange an exchange review for the ordered item.", "Confirm PID ownership first and recommend an exchange review; if unverified, request proof of purchase."],
    ["Product", "Missing Components Policy", "Verified orders missing parts or accessories qualify for a missing-component fulfillment review.", "Confirm PID ownership first and propose shipping missing parts; if unverified, request proof of purchase for manual review."]
  ];
}

function clearDataRowsKeepHeaders_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.deleteRows(2, lastRow - 1);
  }
}

/**
 * Reset Tickets, refresh fictional Product_Registry and Resolution_Policies,
 * and verify Configuration without touching existing secrets, URLs, or sending emails.
 */
function prepareFreshDemo() {
  setupCura();
  const ss = getCuraSpreadsheet_();

  const ticketsSheet = ss.getSheetByName(SHEET_NAMES.TICKETS);
  clearDataRowsKeepHeaders_(ticketsSheet);

  const registrySheet = ss.getSheetByName(SHEET_NAMES.REGISTRY);
  clearDataRowsKeepHeaders_(registrySheet);
  const demoProducts = getDemoProductRegistryRows_();
  registrySheet.getRange(2, 1, demoProducts.length, REGISTRY_HEADERS.length).setValues(demoProducts);

  const policiesSheet = ss.getSheetByName(SHEET_NAMES.POLICIES);
  clearDataRowsKeepHeaders_(policiesSheet);
  const demoPolicies = getDemoPolicyRows_();
  policiesSheet.getRange(2, 1, demoPolicies.length, POLICY_HEADERS.length).setValues(demoPolicies);

  Logger.log("prepareFreshDemo() complete: Tickets cleared, demo registry/policies refreshed, Configuration & secrets preserved.");
}

/**
 * Separate function to install a 5-minute time trigger safely without duplicates.
 */
function installCuraTrigger() {
  const existing = ScriptApp.getProjectTriggers();
  for (let i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === "processNewEmails") {
      Logger.log("Trigger for processNewEmails already exists. No duplicate created.");
      return;
    }
  }
  ScriptApp.newTrigger("processNewEmails")
    .timeBased()
    .everyMinutes(5)
    .create();
  Logger.log("Installed 5-minute time-driven trigger for processNewEmails().");
}

function ensureSheetWithHeaders_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  const firstRow = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
  const hasAnyHeader = firstRow.some(function (cell) { return String(cell).trim() !== ""; });
  if (!hasAnyHeader) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
  return sheet;
}

function seedMissingRows_(sheet, rowsToSeed, keyFn) {
  const lastRow = sheet.getLastRow();
  const existingKeys = {};
  if (lastRow > 1) {
    const existing = sheet.getRange(2, 1, lastRow - 1, sheet.getLastColumn()).getValues();
    existing.forEach(function (r) {
      const k = keyFn(r);
      if (k) existingKeys[k] = true;
    });
  }
  const toInsert = rowsToSeed.filter(function (r) {
    return !existingKeys[keyFn(r)];
  });
  if (toInsert.length > 0) {
    sheet.getRange(lastRow + 1, 1, toInsert.length, toInsert[0].length).setValues(toInsert);
  }
}

function formatSheetHeaderAndFilter_(sheet) {
  const cols = sheet.getLastColumn();
  if (cols < 1) return;
  const headerRange = sheet.getRange(1, 1, 1, cols);
  headerRange
    .setFontWeight("bold")
    .setBackground("#1E293B")
    .setFontColor("#FFFFFF");
  sheet.setFrozenRows(1);
  if (!sheet.getFilter() && sheet.getLastRow() >= 1) {
    sheet.getRange(1, 1, Math.max(sheet.getLastRow(), 1), cols).createFilter();
  }
}

function ensureGmailLabel_(labelName) {
  let label = GmailApp.getUserLabelByName(labelName);
  if (!label) {
    label = GmailApp.createLabel(labelName);
  }
  return label;
}

/* =========================================================================
 * 2. CONFIGURATION & SHEET HELPERS
 * ========================================================================= */

/**
 * Open the Cura database spreadsheet by SPREADSHEET_ID stored in Script Properties.
 * Using openById() allows standalone Apps Script projects (not just container-bound scripts) to work reliably.
 */
function getCuraSpreadsheet_() {
  const id = PropertiesService.getScriptProperties()
    .getProperty("SPREADSHEET_ID");

  if (!id) throw new Error("SPREADSHEET_ID is missing.");

  return SpreadsheetApp.openById(id);
}

/**
 * Read a setting from Script Properties first (for overrides/secrets), falling back to the Configuration tab.
 */
function getSetting_(key, fallbackValue) {
  const props = PropertiesService.getScriptProperties();
  const propVal = props.getProperty(key);
  if (propVal && propVal.trim() !== "") {
    return propVal.trim();
  }

  const ss = getCuraSpreadsheet_();
  const cfgSheet = ss.getSheetByName(SHEET_NAMES.CONFIG);
  if (cfgSheet && cfgSheet.getLastRow() > 1) {
    const rows = cfgSheet.getRange(2, 1, cfgSheet.getLastRow() - 1, 2).getValues();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === key && String(rows[i][1]).trim() !== "") {
        return String(rows[i][1]).trim();
      }
    }
  }
  return fallbackValue;
}

function getPoliciesByCategory_(category) {
  const ss = getCuraSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.POLICIES);
  if (!sheet || sheet.getLastRow() <= 1) return "";

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).getValues();
  const lines = [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).trim().toLowerCase() === category.toLowerCase()) {
      lines.push(
        "- " + rows[i][1] + ": " + rows[i][2] +
        " (Guideline: " + rows[i][3] + ")"
      );
    }
  }
  return lines.join("\n");
}

function extractEmailAddress_(rawFrom) {
  if (!rawFrom) return "";
  const match = String(rawFrom).match(/<([^>]+)>/);
  const email = match ? match[1] : String(rawFrom);
  return email.trim().toLowerCase();
}

function constantTimeEquals_(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  if (strA.length !== strB.length || strA.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

function escapeHtml_(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* =========================================================================
 * 3. ML API CLIENT & PRODUCT VERIFICATION
 * ========================================================================= */

/**
 * Call FastAPI /predict with custom header X-Cura-Secret.
 * Never falls back to Gemini for classification.
 */
function callMlClassifier_(subject, body) {
  const props = PropertiesService.getScriptProperties();
  const mlUrl = (props.getProperty("ML_API_URL") || "").trim();
  const mlSecret = (props.getProperty("ML_API_SECRET") || "").trim();

  if (!mlUrl || !mlSecret) {
    return { ok: false, error: "ML_API_URL or ML_API_SECRET is not configured in Script Properties." };
  }

  try {
    const response = UrlFetchApp.fetch(mlUrl, {
      method: "post",
      contentType: "application/json",
      headers: {
        "X-Cura-Secret": mlSecret
      },
      payload: JSON.stringify({
        subject: subject || "",
        body: body || ""
      }),
      muteHttpExceptions: true
    });

    const code = response.getResponseCode();
    if (code !== 200) {
      Logger.log("[Cura ML] HTTP " + code + " returned by /predict.");
      return { ok: false, error: "ML API returned HTTP " + code };
    }

    const parsed = JSON.parse(response.getContentText());
    if (!parsed || (parsed.category !== "Service" && parsed.category !== "Product")) {
      return { ok: false, error: "Unexpected ML API response payload." };
    }
    return { ok: true, data: parsed };
  } catch (err) {
    Logger.log("[Cura ML] Request error: " + err.message);
    return { ok: false, error: "ML API unreachable: " + err.message };
  }
}

/**
 * Manual diagnostic: verify /health and authenticated /predict connectivity.
 */
function testMlApiConnection() {
  const mlUrl = (PropertiesService.getScriptProperties().getProperty("ML_API_URL") || "").trim();
  if (!mlUrl) {
    throw new Error("Set ML_API_URL in Script Properties first.");
  }
  const healthUrl = mlUrl.replace(/\/predict\/?$/, "/health");
  const healthRes = UrlFetchApp.fetch(healthUrl, { method: "get", muteHttpExceptions: true });
  Logger.log("/health HTTP " + healthRes.getResponseCode() + ": " + healthRes.getContentText());

  const predRes = callMlClassifier_("PID-1001 mouse issue", "My wireless mouse has a broken scroll wheel.");
  Logger.log("/predict test result: " + JSON.stringify(predRes));
}

/**
 * Verify PID existence, customer email ownership, return window, and warranty.
 */
function verifyProductPid_(pid, senderEmail) {
  if (!pid) {
    return {
      status: "Missing PID",
      detailsText: "No PID-XXXX found in email. Ownership not verified."
    };
  }

  const ss = getCuraSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.REGISTRY);
  if (!sheet || sheet.getLastRow() <= 1) {
    return {
      status: "Invalid PID",
      detailsText: "Product_Registry is empty. PID " + pid + " not found."
    };
  }

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, REGISTRY_HEADERS.length).getValues();
  const normPid = pid.trim().toUpperCase();
  const normSender = String(senderEmail || "").trim().toLowerCase();

  for (let i = 0; i < rows.length; i++) {
    const rowPid = String(rows[i][0] || "").trim().toUpperCase();
    if (rowPid === normPid) {
      const productName = rows[i][1];
      const regEmail = String(rows[i][2] || "").trim().toLowerCase();
      const purchaseDateRaw = rows[i][3];
      const returnDays = Number(rows[i][4] || 0);
      const warrantyMonths = Number(rows[i][5] || 0);
      const policyText = String(rows[i][6] || "");

      if (regEmail !== normSender) {
        return {
          status: "Ownership Mismatch",
          detailsText: "PID " + normPid + " exists in registry, but sender email (" + normSender + ") does not match registered owner."
        };
      }

      const purchaseDate = (purchaseDateRaw instanceof Date)
        ? new Date(purchaseDateRaw.getTime())
        : new Date(String(purchaseDateRaw) + "T00:00:00");

      const today = new Date();
      const returnDeadline = new Date(purchaseDate.getTime() + returnDays * 24 * 60 * 60 * 1000);
      const warrantyDeadline = new Date(purchaseDate.getTime());
      warrantyDeadline.setMonth(warrantyDeadline.getMonth() + warrantyMonths);

      const withinReturn = today <= returnDeadline;
      const withinWarranty = today <= warrantyDeadline;
      const formattedPurchase = Utilities.formatDate(purchaseDate, Session.getScriptTimeZone(), "yyyy-MM-dd");

      const status = withinReturn ? "Verified" : "Return Window Expired";
      const details = [
        "Product Name: " + productName,
        "Registered Email Match: YES",
        "Purchase Date: " + formattedPurchase,
        "Return Window: " + returnDays + " days (" + (withinReturn ? "Active" : "Expired") + ")",
        "Warranty: " + warrantyMonths + " months (" + (withinWarranty ? "Active" : "Expired") + ")",
        "Product Policy: " + policyText
      ].join("\n");

      return { status: status, detailsText: details };
    }
  }

  return {
    status: "Invalid PID",
    detailsText: "PID " + normPid + " was not found in Product_Registry."
  };
}

/* =========================================================================
 * 4. GMAIL INBOX PROCESSING & TICKET CREATION
 * ========================================================================= */

/**
 * Poll Gmail for unprocessed inbox emails, classify via ML API, run Gemini,
 * create tickets in Google Sheets, send emails, and apply CURA_PROCESSED.
 */
function processNewEmails() {
  if (isDryRun_()) {
    Logger.log("[DRY_RUN] processNewEmails() skipped because DRY_RUN is true.");
    return;
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log("processNewEmails() skipped: another run is already in progress.");
    return;
  }

  try {
    const labelName = getSetting_("GMAIL_LABEL", "CURA_PROCESSED");
    const label = ensureGmailLabel_(labelName);
    const managerEmail = getSetting_("MANAGER_EMAIL", "");
    const selfEmail = extractEmailAddress_(Session.getActiveUser().getEmail());

    const query = "in:inbox -label:" + labelName + " -from:me";
    const threads = GmailApp.search(query, 0, MAX_EMAILS_PER_RUN);
    Logger.log("Found " + threads.length + " unprocessed thread(s).");

    for (let t = 0; t < threads.length; t++) {
      const thread = threads[t];
      const messages = thread.getMessages();
      const latestMsg = messages[messages.length - 1];
      const senderEmail = extractEmailAddress_(latestMsg.getFrom());

      // Never process emails sent by the Cura account itself
      if (!senderEmail || (selfEmail && senderEmail === selfEmail)) {
        thread.addLabel(label);
        continue;
      }

      const subject = latestMsg.getSubject() || "(No Subject)";
      const body = (latestMsg.getPlainBody() || "").trim().slice(0, 4000);
      const receivedAt = latestMsg.getDate();

      handleIncomingComplaint_(senderEmail, subject, body, receivedAt, managerEmail);
      thread.addLabel(label);
    }
  } finally {
    lock.releaseLock();
  }
}

function handleIncomingComplaint_(senderEmail, subject, body, receivedAt, managerEmail) {
  const mlRes = callMlClassifier_(subject, body);

  // Case 1: ML API unavailable -> do NOT call Gemini to classify
  if (!mlRes.ok) {
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: "Pending Classification",
      classificationMethod: "API_ERROR",
      confidence: "",
      pid: "",
      verificationStatus: "Not Applicable",
      summary: "ML API unavailable: " + mlRes.error,
      proposedResolution: "Manual classification and review required.",
      managerDecision: "Pending",
      managerNotes: "",
      customerDecision: "Pending",
      status: "Manual Review",
      actionToken: Utilities.getUuid()
    });
    notifyManagerManualReview_(managerEmail, ticket, "ML API could not be reached.");
    return;
  }

  const pred = mlRes.data;
  const pid = pred.pid || "";

  // Verify PID immediately if Product
  let verification = { status: "Not Applicable", detailsText: "" };
  if (pred.category === "Product") {
    verification = verifyProductPid_(pid, senderEmail);
  }

  // Case 2: Low ML confidence (< 0.60) -> Manual Review without spending Gemini quota
  if (pred.needs_manual_review) {
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: pred.category,
      classificationMethod: pred.classification_method,
      confidence: pred.confidence,
      pid: pid,
      verificationStatus: verification.status,
      summary: "Low ML confidence (" + pred.confidence + "). Skipped Gemini for manual review.",
      proposedResolution: "Please review complaint category and reply manually.",
      managerDecision: "Pending",
      managerNotes: "",
      customerDecision: "Pending",
      status: "Manual Review",
      actionToken: Utilities.getUuid()
    });
    notifyManagerManualReview_(managerEmail, ticket, "ML confidence below threshold.");
    return;
  }

  // Case 3: Call the appropriate Gemini Specialist ONCE
  const policiesText = getPoliciesByCategory_(pred.category);
  let geminiRes;
  if (pred.category === "Service") {
    geminiRes = generateServiceResolution({
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      policiesText: policiesText
    });
  } else {
    geminiRes = generateProductResolution({
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      pid: pid,
      verificationStatus: verification.status,
      registryDetailsText: verification.detailsText,
      policiesText: policiesText
    });
  }

  // If Gemini failed or hit application rate limit -> Manual Review
  if (!geminiRes.ok) {
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: pred.category,
      classificationMethod: pred.classification_method,
      confidence: pred.confidence,
      pid: pid,
      verificationStatus: verification.status,
      summary: "Gemini skipped/failed: " + geminiRes.error,
      proposedResolution: "Manual resolution required.",
      managerDecision: "Pending",
      managerNotes: "",
      customerDecision: "Pending",
      status: "Manual Review",
      actionToken: Utilities.getUuid()
    });
    notifyManagerManualReview_(managerEmail, ticket, geminiRes.error);
    return;
  }

  const g = geminiRes.data;
  const combinedResolution = g.proposed_resolution + CUSTOMER_DRAFT_MARKER + g.customer_response;
  const token = Utilities.getUuid();

  if (pred.category === "Service") {
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: "Service",
      classificationMethod: pred.classification_method,
      confidence: pred.confidence,
      pid: "",
      verificationStatus: "Not Applicable",
      summary: g.summary,
      proposedResolution: combinedResolution,
      managerDecision: "Pending",
      managerNotes: "",
      customerDecision: "Not Applicable",
      status: "Pending Manager Approval",
      actionToken: token
    });
    sendManagerServiceReviewEmail_(managerEmail, ticket, g);
    return;
  }

  // Product branch
  const ownershipFailed = (
    verification.status === "Missing PID" ||
    verification.status === "Invalid PID" ||
    verification.status === "Ownership Mismatch"
  );

  if (ownershipFailed) {
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: "Product",
      classificationMethod: pred.classification_method,
      confidence: pred.confidence,
      pid: pid,
      verificationStatus: verification.status,
      summary: g.summary,
      proposedResolution: combinedResolution,
      managerDecision: "Pending",
      managerNotes: "",
      customerDecision: "Awaiting Proof",
      status: "Manual Review",
      actionToken: token
    });
    sendCustomerProofRequestEmail_(ticket, g);
    notifyManagerManualReview_(managerEmail, ticket, "Product verification status: " + verification.status);
  } else {
    // Verified or Return Window Expired (ownership confirmed)
    const ticket = createTicket({
      receivedAt: receivedAt,
      customerEmail: senderEmail,
      subject: subject,
      body: body,
      category: "Product",
      classificationMethod: pred.classification_method,
      confidence: pred.confidence,
      pid: pid,
      verificationStatus: verification.status,
      summary: g.summary,
      proposedResolution: combinedResolution,
      managerDecision: "Not Required",
      managerNotes: "",
      customerDecision: "Pending",
      status: "Pending",
      actionToken: token
    });
    sendCustomerProductResolutionEmail_(ticket, g);
  }
}

/**
 * Append a new ticket row to the Tickets sheet and return the saved ticket object.
 */
function createTicket(data) {
  const ss = getCuraSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.TICKETS);
  const now = new Date();
  const nextNum = Math.max(sheet.getLastRow(), 1);
  const ticketId = "CURA-" + Utilities.formatString("%04d", nextNum);

  const row = [
    ticketId,
    data.receivedAt || now,
    data.customerEmail,
    data.subject,
    data.body,
    data.category,
    data.classificationMethod,
    data.confidence,
    data.pid || "",
    data.verificationStatus,
    data.summary,
    data.proposedResolution,
    data.managerDecision,
    data.managerNotes || "",
    data.customerDecision,
    data.status,
    data.actionToken,
    now,
    now
  ];

  sheet.appendRow(row);
  data.ticketId = ticketId;
  return data;
}

function extractCustomerDraft_(proposedResolutionText) {
  const text = String(proposedResolutionText || "");
  const idx = text.indexOf(CUSTOMER_DRAFT_MARKER);
  if (idx !== -1) {
    return text.slice(idx + CUSTOMER_DRAFT_MARKER.length).trim();
  }
  return text;
}

/* =========================================================================
 * 5. EMAIL NOTIFICATIONS (NO API SECRETS, TOKENIZED LINKS)
 * ========================================================================= */

/**
 * Read the deployed Web App /exec URL from Script Properties so email links always point to the live deployment.
 */
function getWebAppBaseUrl_() {
  const url = PropertiesService.getScriptProperties()
    .getProperty("WEB_APP_URL");

  if (!url) {
    throw new Error("WEB_APP_URL is missing from Script Properties.");
  }

  return url;
}

function sendManagerServiceReviewEmail_(managerEmail, ticket, geminiData) {
  if (!managerEmail || managerEmail === "manager@example.com") {
    Logger.log("Skipping manager email: configure real MANAGER_EMAIL first.");
    return;
  }
  const baseUrl = getWebAppBaseUrl_();
  const acceptUrl = baseUrl + "?action=manager_accept&ticketId=" + encodeURIComponent(ticket.ticketId) + "&token=" + encodeURIComponent(ticket.actionToken);
  const rejectUrl = baseUrl + "?action=manager_reject&ticketId=" + encodeURIComponent(ticket.ticketId) + "&token=" + encodeURIComponent(ticket.actionToken);

  const html = [
    "<h3>[Cura] Service Ticket Pending Manager Approval: " + escapeHtml_(ticket.ticketId) + "</h3>",
    "<p><strong>Customer:</strong> " + escapeHtml_(ticket.customerEmail) + "<br>",
    "<strong>Subject:</strong> " + escapeHtml_(ticket.subject) + "</p>",
    "<p><strong>Gemini Summary:</strong><br>" + escapeHtml_(geminiData.summary) + "</p>",
    "<p><strong>Proposed Customer Response:</strong><br>" + escapeHtml_(geminiData.customer_response) + "</p>",
    "<p>",
    '<a href="' + acceptUrl + '" style="background:#16a34a;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;margin-right:10px;">ACCEPT &amp; SEND</a>',
    '<a href="' + rejectUrl + '" style="background:#dc2626;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;">REJECT &amp; WRITE CUSTOM REPLY</a>',
    "</p>",
    "<p style='color:#64748b;font-size:12px;'>Links open a confirmation page and require a single-use token.</p>"
  ].join("\n");

  sendEmailSafely_(managerEmail, "[Cura Approval Needed] " + ticket.ticketId + " - " + ticket.subject, "", { htmlBody: html });
}

function sendCustomerProductResolutionEmail_(ticket, geminiData) {
  const baseUrl = getWebAppBaseUrl_();
  const acceptUrl = baseUrl + "?action=customer_accept&ticketId=" + encodeURIComponent(ticket.ticketId) + "&token=" + encodeURIComponent(ticket.actionToken);
  const escalateUrl = baseUrl + "?action=customer_escalate&ticketId=" + encodeURIComponent(ticket.ticketId) + "&token=" + encodeURIComponent(ticket.actionToken);

  const html = [
    "<p>Hello,</p>",
    "<p>Thank you for contacting us regarding ticket <strong>" + escapeHtml_(ticket.ticketId) + "</strong>.</p>",
    "<p>" + escapeHtml_(geminiData.customer_response).replace(/\n/g, "<br>") + "</p>",
    "<p>Please choose an option below:</p>",
    "<p>",
    '<a href="' + acceptUrl + '" style="background:#16a34a;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;margin-right:10px;">Accept Resolution</a>',
    '<a href="' + escalateUrl + '" style="background:#d97706;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;">Escalate Complaint</a>',
    "</p>",
    "<p style='color:#64748b;font-size:12px;'>These single-use links open a confirmation screen before updating your ticket.</p>"
  ].join("\n");

  sendEmailSafely_(ticket.customerEmail, "Re: " + ticket.subject + " [" + ticket.ticketId + "]", "", { htmlBody: html });
}

function sendCustomerProofRequestEmail_(ticket, geminiData) {
  const html = [
    "<p>Hello,</p>",
    "<p>Thank you for contacting us regarding ticket <strong>" + escapeHtml_(ticket.ticketId) + "</strong>.</p>",
    "<p>" + escapeHtml_(geminiData.customer_response).replace(/\n/g, "<br>") + "</p>",
    "<p style='color:#64748b;font-size:12px;'>Your ticket is flagged for verification (" + escapeHtml_(ticket.verificationStatus) + ").</p>"
  ].join("\n");
  sendEmailSafely_(ticket.customerEmail, "Re: " + ticket.subject + " [" + ticket.ticketId + "]", "", { htmlBody: html });
}

function notifyManagerManualReview_(managerEmail, ticket, reason) {
  if (!managerEmail || managerEmail === "manager@example.com") return;
  const body = [
    "Ticket ID: " + ticket.ticketId,
    "Category: " + ticket.category,
    "Customer: " + ticket.customerEmail,
    "Subject: " + ticket.subject,
    "PID: " + (ticket.pid || "None"),
    "Verification Status: " + ticket.verificationStatus,
    "Reason: " + reason
  ].join("\n");
  sendEmailSafely_(managerEmail, "[Cura Manual Review] " + ticket.ticketId + " - " + ticket.subject, body);
}

/* =========================================================================
 * 6. WEB APP: SAFE CONFIRMATION PAGES (doGet) & STATE UPDATES (doPost)
 * ========================================================================= */

function findTicketRow_(ticketId) {
  const ss = getCuraSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.TICKETS);
  if (!sheet || sheet.getLastRow() <= 1) return null;

  const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, TICKET_HEADERS.length).getValues();
  for (let i = 0; i < data.length; i++) {
    if (String(data[i][0]).trim() === String(ticketId || "").trim()) {
      return { sheet: sheet, rowIndex: i + 2, values: data[i] };
    }
  }
  return null;
}

/**
 * GET handler: serves Dashboard.html by default, OR renders an escaped HTML
 * confirmation form for tokenized actions (never mutates state on GET).
 */
function doGet(e) {
  if (!e || !e.parameter || !e.parameter.action) {
    return HtmlService.createHtmlOutputFromFile("Dashboard")
      .setTitle("Cura Ticket Management Dashboard")
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  const action = String(e.parameter.action || "");
  const ticketId = String(e.parameter.ticketId || "");
  const token = String(e.parameter.token || "");

  const found = findTicketRow_(ticketId);
  if (!found) {
    return renderStatusPage_("Ticket Not Found", "No ticket matched ID: " + escapeHtml_(ticketId), false);
  }

  const row = found.values;
  const savedToken = String(row[16] || "");
  const status = String(row[15] || "");

  if (!savedToken || savedToken === "USED" || !constantTimeEquals_(token, savedToken)) {
    return renderStatusPage_("Invalid or Expired Link", "This single-use action link is invalid or has already been used.", false);
  }

  const isManagerAction = (action === "manager_accept" || action === "manager_reject");
  const isCustomerAction = (action === "customer_accept" || action === "customer_escalate");

  if (!isManagerAction && !isCustomerAction) {
    return renderStatusPage_("Unsupported Action", "Unknown action requested.", false);
  }

  if (isManagerAction && status !== "Pending Manager Approval") {
    return renderStatusPage_("Action Already Completed", "Ticket " + escapeHtml_(ticketId) + " is currently '" + escapeHtml_(status) + "'.", false);
  }
  if (isCustomerAction && status !== "Pending") {
    return renderStatusPage_("Action Already Completed", "Ticket " + escapeHtml_(ticketId) + " is currently '" + escapeHtml_(status) + "'.", false);
  }

  // Manager identity pre-check if active Google user email is exposed
  const configuredManager = getSetting_("MANAGER_EMAIL", "").toLowerCase();
  const activeEmail = extractEmailAddress_(Session.getActiveUser().getEmail());
  if (isManagerAction && activeEmail && configuredManager && activeEmail !== configuredManager) {
    return renderStatusPage_("Access Denied", "Signed-in account (" + escapeHtml_(activeEmail) + ") is not the configured manager.", false);
  }

  const webAppUrl = getWebAppBaseUrl_();
  const customerDraft = extractCustomerDraft_(row[11]);

  let title = "Confirm Action";
  let extraFields = "";
  if (action === "manager_accept") {
    title = "Confirm Manager Approval (" + escapeHtml_(ticketId) + ")";
    extraFields = "<p><strong>Response that will be sent to customer:</strong></p>" +
      "<div class='box'>" + escapeHtml_(customerDraft).replace(/\n/g, "<br>") + "</div>";
  } else if (action === "manager_reject") {
    title = "Reject Proposed Resolution (" + escapeHtml_(ticketId) + ")";
    extraFields = "<label><strong>Reason / Alternative Customer Response (Required):</strong></label>" +
      "<textarea name='managerNotes' rows='5' required placeholder='Enter your alternative response or rejection reason to send to the customer...'></textarea>";
  } else if (action === "customer_accept") {
    title = "Accept Resolution (" + escapeHtml_(ticketId) + ")";
    extraFields = "<p>Click confirm below to mark your complaint as <strong>Resolved</strong>.</p>";
  } else if (action === "customer_escalate") {
    title = "Escalate Complaint (" + escapeHtml_(ticketId) + ")";
    extraFields = "<label>Optional escalation note for Customer Care Manager:</label>" +
      "<textarea name='customerNotes' rows='3' placeholder='Explain why you would like a manager to review this...'></textarea>";
  }

  // For consumer @gmail.com accounts where Session.getActiveUser() may be empty, require manager email check on POST
  const managerEmailField = (isManagerAction && !activeEmail)
    ? "<label><strong>Confirm Manager Email:</strong></label><input type='email' name='managerEmailInput' required placeholder='manager@yourdomain.com'>"
    : "";

  const html = [
    "<!DOCTYPE html><html><head><meta charset='utf-8'><style>",
    "body{font-family:Arial,sans-serif;background:#f8fafc;color:#0f172a;padding:30px;}",
    ".card{max-width:640px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:24px;}",
    ".box{background:#f1f5f9;padding:12px;border-radius:6px;margin:10px 0;}",
    "textarea,input[type=email]{width:100%;padding:8px;margin:8px 0 16px;border:1px solid #94a3b8;border-radius:4px;box-sizing:border-box;}",
    "button{background:#0f172a;color:#fff;border:none;padding:10px 18px;border-radius:6px;cursor:pointer;font-size:14px;}",
    "</style></head><body><div class='card'>",
    "<h2>" + title + "</h2>",
    "<p><strong>Subject:</strong> " + escapeHtml_(row[3]) + "<br><strong>Category:</strong> " + escapeHtml_(row[5]) + "</p>",
    "<p><strong>Complaint:</strong></p><div class='box'>" + escapeHtml_(row[4]).replace(/\n/g, "<br>") + "</div>",
    "<form method='POST' action='" + escapeHtml_(webAppUrl) + "' target='_top'>",
    "<input type='hidden' name='action' value='" + escapeHtml_(action) + "'>",
    "<input type='hidden' name='ticketId' value='" + escapeHtml_(ticketId) + "'>",
    "<input type='hidden' name='token' value='" + escapeHtml_(token) + "'>",
    extraFields,
    managerEmailField,
    "<button type='submit'>Confirm Decision</button>",
    "</form></div></body></html>"
  ].join("");

  return HtmlService.createHtmlOutput(html).setTitle(title);
}

/**
 * POST handler: acquires LockService, validates token & current state,
 * consumes the single-use token, updates Google Sheets, and sends emails.
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || "");
    const ticketId = String(params.ticketId || "");
    const token = String(params.token || "");

    const found = findTicketRow_(ticketId);
    if (!found) {
      return renderStatusPage_("Ticket Not Found", "No ticket matched ID: " + escapeHtml_(ticketId), false);
    }

    const sheet = found.sheet;
    const r = found.rowIndex;
    const row = found.values;
    const savedToken = String(row[16] || "");
    const currentStatus = String(row[15] || "");
    const customerEmail = String(row[2] || "");
    const subject = String(row[3] || "");
    const complaintBody = String(row[4] || "");
    const proposedText = String(row[11] || "");
    const now = new Date();

    if (!savedToken || savedToken === "USED" || !constantTimeEquals_(token, savedToken)) {
      return renderStatusPage_("Invalid or Used Token", "This action link has already been used or is invalid.", false);
    }

    const configuredManager = getSetting_("MANAGER_EMAIL", "").toLowerCase();
    const activeEmail = extractEmailAddress_(Session.getActiveUser().getEmail());
    const submittedManagerEmail = extractEmailAddress_(params.managerEmailInput || "");

    if (action === "manager_accept" || action === "manager_reject") {
      if (currentStatus !== "Pending Manager Approval") {
        return renderStatusPage_("Duplicate Action Blocked", "Ticket is already '" + escapeHtml_(currentStatus) + "'.", false);
      }
      const verifiedEmail = activeEmail || submittedManagerEmail;
      if (!verifiedEmail || (configuredManager && verifiedEmail !== configuredManager)) {
        return renderStatusPage_("Manager Verification Failed", "Submitted email does not match configured MANAGER_EMAIL.", false);
      }

      if (action === "manager_accept") {
        const draft = extractCustomerDraft_(proposedText);
        sheet.getRange(r, 13).setValue("Accepted");
        sheet.getRange(r, 14).setValue("Approved by manager (" + verifiedEmail + ")");
        sheet.getRange(r, 16).setValue("Resolved");
        sheet.getRange(r, 17).setValue("USED");
        sheet.getRange(r, 19).setValue(now);

        sendEmailSafely_(
          customerEmail,
          "Re: " + subject + " [" + ticketId + "]",
          "Hello,\n\n" + draft + "\n\nBest regards,\nCustomer Care Team"
        );
        return renderStatusPage_("Resolution Approved & Sent", "Ticket " + escapeHtml_(ticketId) + " marked Resolved and response emailed to customer.", true);
      }

      // manager_reject
      const managerNotes = String(params.managerNotes || "").trim();
      if (!managerNotes) {
        return renderStatusPage_("Rejection Reason Required", "Please go back and provide a reason or alternative customer response.", false);
      }
      sheet.getRange(r, 13).setValue("Rejected");
      sheet.getRange(r, 14).setValue(managerNotes);
      sheet.getRange(r, 16).setValue("Resolved");
      sheet.getRange(r, 17).setValue("USED");
      sheet.getRange(r, 19).setValue(now);

      sendEmailSafely_(
        customerEmail,
        "Re: " + subject + " [" + ticketId + "]",
        "Hello,\n\n" + managerNotes + "\n\nBest regards,\nCustomer Care Manager"
      );
      return renderStatusPage_("Custom Response Sent", "Ticket " + escapeHtml_(ticketId) + " recorded Manager Rejection and sent custom response to customer.", true);
    }

    if (action === "customer_accept" || action === "customer_escalate") {
      if (currentStatus !== "Pending") {
        return renderStatusPage_("Duplicate Action Blocked", "Ticket is already '" + escapeHtml_(currentStatus) + "'.", false);
      }

      if (action === "customer_accept") {
        sheet.getRange(r, 15).setValue("Accepted");
        sheet.getRange(r, 16).setValue("Resolved");
        sheet.getRange(r, 17).setValue("USED");
        sheet.getRange(r, 19).setValue(now);
        return renderStatusPage_("Thank You", "Ticket " + escapeHtml_(ticketId) + " is now marked as Resolved.", true);
      }

      // customer_escalate
      const customerNotes = String(params.customerNotes || "").trim();
      sheet.getRange(r, 15).setValue("Escalated" + (customerNotes ? " - " + customerNotes : ""));
      sheet.getRange(r, 16).setValue("Escalated");
      sheet.getRange(r, 17).setValue("USED");
      sheet.getRange(r, 19).setValue(now);

      if (configuredManager && configuredManager !== "manager@example.com") {
        const escalationMsg = [
          "Customer escalated ticket: " + ticketId,
          "Customer: " + customerEmail,
          "Subject: " + subject,
          "PID: " + (row[8] || "None") + " (" + row[9] + ")",
          "Customer Note: " + (customerNotes || "None provided"),
          "\nOriginal Complaint:\n" + complaintBody,
          "\nProposed Resolution:\n" + extractCustomerDraft_(proposedText)
        ].join("\n");
        sendEmailSafely_(configuredManager, "[Cura ESCALATED] " + ticketId + " - " + subject, escalationMsg);
      }
      return renderStatusPage_("Complaint Escalated", "Ticket " + escapeHtml_(ticketId) + " has been escalated to our Customer Care Manager.", true);
    }

    return renderStatusPage_("Invalid Action", "Unrecognized POST action.", false);
  } finally {
    lock.releaseLock();
  }
}

function renderStatusPage_(title, message, success) {
  const color = success ? "#16a34a" : "#dc2626";
  const html = [
    "<!DOCTYPE html><html><head><meta charset='utf-8'><style>",
    "body{font-family:Arial,sans-serif;background:#f8fafc;padding:40px;}",
    ".card{max-width:540px;margin:0 auto;background:#fff;border-top:4px solid " + color + ";border-radius:8px;padding:24px;box-shadow:0 1px 4px rgba(0,0,0,0.08);}",
    "</style></head><body><div class='card'>",
    "<h2>" + escapeHtml_(title) + "</h2>",
    "<p>" + escapeHtml_(message) + "</p>",
    "</div></body></html>"
  ].join("");
  return HtmlService.createHtmlOutput(html).setTitle(title);
}

/* =========================================================================
 * 7. DASHBOARD DATA RETRIEVAL (CALLED VIA google.script.run)
 * ========================================================================= */

/**
 * Return summary counts and sanitized tickets (Action_Token explicitly excluded).
 */
function getDashboardData() {
  const ss = getCuraSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_NAMES.TICKETS);
  const summary = {
    total: 0,
    pendingManagerApproval: 0,
    pending: 0,
    resolved: 0,
    escalated: 0,
    manualReview: 0
  };

  if (!sheet || sheet.getLastRow() <= 1) {
    return { summary: summary, tickets: [] };
  }

  const tz = Session.getScriptTimeZone();
  const formatTs = function (val) {
    if (val instanceof Date) return Utilities.formatDate(val, tz, "yyyy-MM-dd HH:mm");
    return String(val || "");
  };

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, TICKET_HEADERS.length).getValues();
  const tickets = [];

  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const status = String(r[15] || "");
    summary.total++;
    if (status === "Pending Manager Approval") summary.pendingManagerApproval++;
    else if (status === "Pending") summary.pending++;
    else if (status === "Resolved") summary.resolved++;
    else if (status === "Escalated") summary.escalated++;
    else if (status === "Manual Review") summary.manualReview++;

    tickets.push({
      ticketId: String(r[0] || ""),
      receivedAt: formatTs(r[1]),
      customerEmail: String(r[2] || ""),
      subject: String(r[3] || ""),
      body: String(r[4] || ""),
      category: String(r[5] || ""),
      classificationMethod: String(r[6] || ""),
      confidence: r[7] === "" ? "-" : String(r[7]),
      pid: String(r[8] || "-"),
      verificationStatus: String(r[9] || ""),
      summary: String(r[10] || ""),
      proposedResolution: String(r[11] || ""),
      managerDecision: String(r[12] || ""),
      managerNotes: String(r[13] || ""),
      customerDecision: String(r[14] || ""),
      status: status,
      // Action_Token (index 16) intentionally omitted from browser payload
      createdAt: formatTs(r[17]),
      lastUpdated: formatTs(r[18])
    });
  }

  return { summary: summary, tickets: tickets };
}
