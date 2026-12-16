/**
 * Cura - Gemini.gs
 * ----------------developed by chiranth
 * Handles Gemini API communication with:
 *   - Mandatory application-level rate limiting (minute + daily caps via PropertiesService + LockService)
 *   - Low-cost Flash-Lite model selection via Script Property GEMINI_MODEL (default: gemini-3.5-flash-lite)
 *   - Max 2 exponential-backoff retries on temporary 429/5xx errors (never retries permanent 4xx errors)
 *   - Two separate specialist prompts (Service vs Product) with strict anti-hallucination rules
 */

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_MAX_PER_MINUTE = 8;
const DEFAULT_MAX_PER_DAY = 100;
const GEMINI_RATE_STATE_KEY = "GEMINI_RATE_STATE";
const MAX_TEMP_RETRIES = 2;

/**
 * Read Gemini configuration from Script Properties (never hardcoded across logic).
 */
function getGeminiConfig_() {
  const props = PropertiesService.getScriptProperties();
  const apiKey = (props.getProperty("GEMINI_API_KEY") || "").trim();
  const model = (props.getProperty("GEMINI_MODEL") || DEFAULT_GEMINI_MODEL).trim();
  const maxPerMinute = parseInt(props.getProperty("GEMINI_MAX_PER_MINUTE") || DEFAULT_MAX_PER_MINUTE, 10);
  const maxPerDay = parseInt(props.getProperty("GEMINI_MAX_PER_DAY") || DEFAULT_MAX_PER_DAY, 10);

  return {
    apiKey: apiKey,
    model: model || DEFAULT_GEMINI_MODEL,
    maxPerMinute: isNaN(maxPerMinute) || maxPerMinute <= 0 ? DEFAULT_MAX_PER_MINUTE : maxPerMinute,
    maxPerDay: isNaN(maxPerDay) || maxPerDay <= 0 ? DEFAULT_MAX_PER_DAY : maxPerDay
  };
}

/**
 * Application-level rate limiter protected by LockService.
 * Stores rolling 60-second timestamps and daily call count in Script Properties.
 */
function checkAndRecordGeminiQuota_() {
  const cfg = getGeminiConfig_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const props = PropertiesService.getScriptProperties();
    const nowMs = Date.now();
    const todayStr = Utilities.formatDate(new Date(nowMs), Session.getScriptTimeZone(), "yyyy-MM-dd");

    let state = { day: todayStr, dayCount: 0, minuteTimestamps: [] };
    const raw = props.getProperty(GEMINI_RATE_STATE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          state = parsed;
        }
      } catch (e) {
        // Reset cleanly if state was corrupted
      }
    }

    // Reset daily counter on a new calendar day
    if (state.day !== todayStr) {
      state.day = todayStr;
      state.dayCount = 0;
    }

    // Keep only timestamps within the last 60 seconds
    const recent = (Array.isArray(state.minuteTimestamps) ? state.minuteTimestamps : [])
      .filter(function (ts) { return (nowMs - ts) < 60000; });

    // Enforce free-tier daily cap before making any external HTTP request
    if (state.dayCount >= cfg.maxPerDay) {
      Logger.log("[Cura RateLimiter] Daily cap reached (" + state.dayCount + "/" + cfg.maxPerDay + ").");
      return {
        allowed: false,
        reason: "Daily application Gemini limit reached (" + state.dayCount + "/" + cfg.maxPerDay + ")."
      };
    }

    // Enforce rolling 60-second cap to prevent burst 429 quota errors
    if (recent.length >= cfg.maxPerMinute) {
      Logger.log("[Cura RateLimiter] Per-minute cap reached (" + recent.length + "/" + cfg.maxPerMinute + ").");
      return {
        allowed: false,
        reason: "Per-minute application Gemini limit reached (" + recent.length + "/" + cfg.maxPerMinute + ")."
      };
    }

    // Record this request slot before releasing the lock
    recent.push(nowMs);
    state.minuteTimestamps = recent;
    state.dayCount = state.dayCount + 1;
    props.setProperty(GEMINI_RATE_STATE_KEY, JSON.stringify(state));

    return { allowed: true, dayCount: state.dayCount, minuteCount: recent.length };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Build the Service Complaint Specialist prompt.
 * Note: Gemini does NOT classify the complaint; category is already 'Service'.
 */
function buildServiceSpecialistPrompt_(ctx) {
  return [
    "You are Cura's Service Complaint Resolution Specialist.",
    "The complaint has ALREADY been classified as: Service.",
    "Do NOT reclassify the complaint or mention internal ML models.",
    "",
    "STRICT RULES:",
    "1. Ground your resolution strictly in the provided Service policies.",
    "2. Never invent refunds, automatic credits, billing changes, or external system actions.",
    "3. Keep the customer response polite, empathetic, concise, and ready for Customer Care Manager approval.",
    "4. If the provided information or policy is insufficient, set next_action to 'manual_review' and explain why.",
    "5. Return ONLY valid JSON with these exact 5 string keys:",
    '   {"summary": "", "proposed_resolution": "", "customer_response": "", "next_action": "", "reason": ""}',
    "",
    "CUSTOMER EMAIL: " + (ctx.customerEmail || "Unknown"),
    "SUBJECT: " + (ctx.subject || ""),
    "COMPLAINT BODY:\n" + (ctx.body || ""),
    "",
    "APPLICABLE SERVICE POLICIES:\n" + (ctx.policiesText || "No service policies found.")
  ].join("\n");
}

/**
 * Build the Product Complaint Specialist prompt.
 * Note: Gemini does NOT classify the complaint and MUST respect Google Sheets verification status.
 */
function buildProductSpecialistPrompt_(ctx) {
  return [
    "You are Cura's Product Complaint Resolution Specialist.",
    "The complaint has ALREADY been classified as: Product.",
    "Do NOT reclassify the complaint.",
    "",
    "STRICT RULES:",
    "1. Never invent purchase dates, order history, warranty coverage, or policy terms.",
    "2. Never claim a refund has been issued or a replacement has been dispatched.",
    "3. Do not automatically approve financial or replacement transactions; only propose or recommend next steps.",
    "4. CRITICAL VERIFICATION RULE: Check VERIFICATION STATUS below.",
    "   - If VERIFICATION STATUS is NOT 'Verified' (e.g., Missing PID, Invalid PID, Ownership Mismatch, Return Window Expired):",
    "     NEVER confirm product ownership or promise return/replacement eligibility.",
    "     For Missing PID / Invalid PID / Ownership Mismatch, politely ask for proof of purchase or recommend manual review.",
    "     For Return Window Expired, state that the return window has passed and check if verified warranty info applies.",
    "5. Return ONLY valid JSON with these exact 5 string keys:",
    '   {"summary": "", "proposed_resolution": "", "customer_response": "", "next_action": "", "reason": ""}',
    "",
    "CUSTOMER EMAIL: " + (ctx.customerEmail || "Unknown"),
    "SUBJECT: " + (ctx.subject || ""),
    "COMPLAINT BODY:\n" + (ctx.body || ""),
    "",
    "DETECTED PID: " + (ctx.pid || "None"),
    "VERIFICATION STATUS: " + (ctx.verificationStatus || "Missing PID"),
    "PRODUCT REGISTRY DETAILS:\n" + (ctx.registryDetailsText || "No verified registry record available."),
    "",
    "APPLICABLE PRODUCT POLICIES:\n" + (ctx.policiesText || "No product policies found.")
  ].join("\n");
}

/**
 * Parse and validate Gemini's JSON output into the required 5 fields.
 */
function parseAndValidateGeminiJson_(rawText) {
  if (!rawText || typeof rawText !== "string") {
    return { ok: false, error: "Empty response from Gemini." };
  }

  // Defensively strip markdown fences if the model wrapped JSON
  let cleaned = rawText.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    return { ok: false, error: "Malformed JSON returned by Gemini." };
  }

  const requiredKeys = ["summary", "proposed_resolution", "customer_response", "next_action", "reason"];
  for (let i = 0; i < requiredKeys.length; i++) {
    const k = requiredKeys[i];
    if (typeof parsed[k] !== "string" || !parsed[k].trim()) {
      return { ok: false, error: "Gemini JSON missing required non-empty field: " + k };
    }
    parsed[k] = parsed[k].trim();
  }

  return { ok: true, data: parsed };
}

/**
 * Call Gemini REST API once (with rate limiter check and max 2 backoff retries on 429/5xx).
 */
function callGeminiStructured_(promptText) {
  const cfg = getGeminiConfig_();
  if (!cfg.apiKey) {
    return { ok: false, rateLimited: false, error: "GEMINI_API_KEY is not set in Script Properties." };
  }

  // Enforce local minute/day quota before making any external call
  const quota = checkAndRecordGeminiQuota_();
  if (!quota.allowed) {
    return { ok: false, rateLimited: true, error: quota.reason };
  }

  const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
    encodeURIComponent(cfg.model) + ":generateContent";

  const payload = {
    contents: [{ parts: [{ text: promptText }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 600,
      responseMimeType: "application/json"
    }
  };

  // Send API key via header instead of query parameter so it never leaks in URLs/logs
  const options = {
    method: "post",
    contentType: "application/json",
    headers: {
      "x-goog-api-key": cfg.apiKey
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  for (let attempt = 0; attempt <= MAX_TEMP_RETRIES; attempt++) {
    try {
      const response = UrlFetchApp.fetch(url, options);
      const code = response.getResponseCode();
      const bodyText = response.getContentText();

      if (code === 200) {
        let apiJson;
        try {
          apiJson = JSON.parse(bodyText);
        } catch (parseErr) {
          return { ok: false, rateLimited: false, error: "Invalid API JSON envelope from Gemini." };
        }

        const candidateText =
          apiJson &&
          apiJson.candidates &&
          apiJson.candidates[0] &&
          apiJson.candidates[0].content &&
          apiJson.candidates[0].content.parts &&
          apiJson.candidates[0].content.parts[0] &&
          apiJson.candidates[0].content.parts[0].text;

        const validated = parseAndValidateGeminiJson_(candidateText);
        if (!validated.ok) {
          return { ok: false, rateLimited: false, error: validated.error };
        }
        return { ok: true, rateLimited: false, data: validated.data, model: cfg.model };
      }

      // Permanent client/config errors -> do NOT retry and do NOT silently switch to Pro
      if (code === 400 || code === 401 || code === 403 || code === 404) {
        Logger.log("[Cura Gemini] Permanent HTTP " + code + " for model '" + cfg.model + "'.");
        return {
          ok: false,
          rateLimited: false,
          error: "Gemini permanent error (HTTP " + code + ") for model '" + cfg.model + "'. Check API key or GEMINI_MODEL."
        };
      }

      // Temporary 429 / 5xx errors -> exponential backoff up to MAX_TEMP_RETRIES
      if (code === 429 || code >= 500) {
        Logger.log("[Cura Gemini] Temporary HTTP " + code + " on attempt " + (attempt + 1) + ".");
        if (attempt < MAX_TEMP_RETRIES) {
          Utilities.sleep(2000 * Math.pow(2, attempt)); // 2s, then 4s
          continue;
        }
        return {
          ok: false,
          rateLimited: (code === 429),
          error: "Gemini temporary error (HTTP " + code + ") after retries."
        };
      }

      return { ok: false, rateLimited: false, error: "Unexpected Gemini HTTP " + code };
    } catch (err) {
      Logger.log("[Cura Gemini] Network error on attempt " + (attempt + 1) + ": " + err.message);
      if (attempt < MAX_TEMP_RETRIES) {
        Utilities.sleep(2000 * Math.pow(2, attempt));
        continue;
      }
      return { ok: false, rateLimited: false, error: "Gemini connection failed: " + err.message };
    }
  }

  return { ok: false, rateLimited: false, error: "Gemini call failed unexpectedly." };
}

/**
 * Public entrypoints used by Code.gs (one call per complaint).
 */
function generateServiceResolution(ctx) {
  const prompt = buildServiceSpecialistPrompt_(ctx);
  return callGeminiStructured_(prompt);
}

function generateProductResolution(ctx) {
  const prompt = buildProductSpecialistPrompt_(ctx);
  return callGeminiStructured_(prompt);
}

/**
 * Manual diagnostic 1: List Flash models supported by your Gemini API key.
 */
function listAvailableGeminiModels() {
  const cfg = getGeminiConfig_();
  if (!cfg.apiKey) {
    throw new Error("Set GEMINI_API_KEY in Script Properties first.");
  }

  const res = UrlFetchApp.fetch("https://generativelanguage.googleapis.com/v1beta/models", {
    method: "get",
    headers: { "x-goog-api-key": cfg.apiKey },
    muteHttpExceptions: true
  });

  const code = res.getResponseCode();
  if (code !== 200) {
    Logger.log("Failed to list models (HTTP " + code + "): " + res.getContentText().slice(0, 300));
    return;
  }

  const data = JSON.parse(res.getContentText());
  const flashModels = (data.models || [])
    .filter(function (m) {
      const methods = m.supportedGenerationMethods || [];
      return methods.indexOf("generateContent") !== -1 &&
        m.name.toLowerCase().indexOf("flash") !== -1;
    })
    .map(function (m) { return m.name.replace("models/", ""); });

  Logger.log("Flash models visible to your API key: " + JSON.stringify(flashModels));
  Logger.log("Currently configured GEMINI_MODEL: " + cfg.model);
}

/**
 * Manual diagnostic 2: Test 1 structured call against the configured GEMINI_MODEL.
 */
function testGeminiConnection() {
  const result = generateServiceResolution({
    customerEmail: "test@example.com",
    subject: "Technician missed appointment",
    body: "The technician did not show up during the 10 AM - 12 PM slot.",
    policiesText: "Missed Appointment Policy: Apologize and offer priority rescheduling."
  });
  Logger.log("Gemini test result: " + JSON.stringify(result));
}
