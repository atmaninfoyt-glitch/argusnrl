const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

const WHATSAPP_URL = "https://chat.whatsapp.com/LjsXdU0p5OrKUmhC7Hm0Ti";
const OWNER_EMAIL = "alokmishra.one@gmail.com";
const DEFAULT_SHEET_ID = "1QoD3fPnfCb9pCTjHWLarINunFBGE_2wUAYzlyzzPJcE";
const REG_TAB = "bootcamp_registrations";
const FUNNEL_TAB = "bootcamp_funnel";

const REG_COLUMNS = [
  "id",
  "created_at_ist",
  "full_name",
  "email",
  "phone",
  "school",
  "city",
  "class_year",
  "source",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "landing_path",
  "referrer",
  "email_status",
  "email_sent_at",
  "email_provider_id",
  "email_error",
  "email_attempts",
  "whatsapp_clicked_at",
  "unsubscribed",
  "notes",
];

const FUNNEL_COLUMNS = [
  "timestamp_ist",
  "iso_ts",
  "event_name",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "landing_path",
  "referrer",
  "visitor_session",
];

const DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "tempmail.com",
  "temp-mail.org",
  "guerrillamail.com",
  "guerrillamailblock.com",
  "10minutemail.com",
  "yopmail.com",
  "trashmail.com",
  "sharklasers.com",
  "discard.email",
  "throwawaymail.com",
  "getnada.com",
  "maildrop.cc",
  "fakeinbox.com",
  "mintemail.com",
  "moakt.com",
  "emailondeck.com",
  "dispostable.com",
  "mailnesia.com",
]);

const ipHits = new Map();
const sentTimestampsHour = [];
let sendChain = Promise.resolve();
let tokenCache = { token: "", expiresAt: 0 };

function escHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

function cleanStr(value, maxLen = 200) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim().slice(0, maxLen);
}

function formatIst(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d) + " IST";
}

function getIstDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function parseIstStringToMs(istStr) {
  const m = String(istStr || "").match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) {
    const parsed = Date.parse(istStr || "");
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+05:30`);
}

function normalizePhoneIndia(raw) {
  let digits = String(raw || "").replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 11) {
    digits = digits.slice(1);
  }
  if (digits.startsWith("91") && digits.length === 12) {
    digits = digits.slice(2);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) {
    return null;
  }
  return `+91${digits}`;
}

function validateEmail(raw) {
  const email = cleanStr(raw, 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  const domain = email.split("@")[1] || "";
  if (DISPOSABLE_DOMAINS.has(domain)) {
    return { ok: false, error: "Disposable email addresses are not permitted." };
  }
  return { ok: true, email };
}

function validateRegistrationInput(body) {
  const errors = {};
  const fullName = cleanStr(body.full_name || body.name, 120);
  if (!fullName || fullName.length < 2) {
    errors.full_name = "Full name is required.";
  }

  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) {
    errors.email = emailCheck.error;
  }

  const normalizedPhone = normalizePhoneIndia(body.phone);
  if (!normalizedPhone) {
    errors.phone = "Enter a valid 10-digit Indian mobile number (or +91 format).";
  }

  const school = cleanStr(body.school, 150);
  const city = cleanStr(body.city, 90);
  const classYear = cleanStr(body.class_year || body.grade, 60);

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors, error: Object.values(errors)[0] };
  }

  return {
    ok: true,
    data: {
      full_name: fullName,
      email: emailCheck.email,
      phone: normalizedPhone,
      school,
      city,
      class_year: classYear,
      source: cleanStr(body.source || body.utm_source || "website", 100),
      utm_source: cleanStr(body.utm_source, 100),
      utm_medium: cleanStr(body.utm_medium, 100),
      utm_campaign: cleanStr(body.utm_campaign, 120),
      landing_path: cleanStr(body.landing_path || "/", 240),
      referrer: cleanStr(body.referrer, 240),
      notes: cleanStr(body.notes, 300),
    },
  };
}

function getClientIp(req) {
  const fwd = String(req?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || String(req?.socket?.remoteAddress || "unknown");
}

function checkRateLimit(ip, maxPerHour = 5) {
  const now = Date.now();
  const windowStart = now - 3600_000;
  const arr = (ipHits.get(ip) || []).filter((t) => t > windowStart);
  if (arr.length >= maxPerHour) {
    ipHits.set(ip, arr);
    return { allowed: false, remaining: 0 };
  }
  arr.push(now);
  ipHits.set(ip, arr);
  return { allowed: true, remaining: maxPerHour - arr.length };
}

function getUnSubSecret() {
  return (
    process.env.ARGUS_UNSUB_SECRET ||
    process.env.ADMIN_DASHBOARD_PASSWORD ||
    process.env.RESEND_API_KEY ||
    "argus-bootcamp-unsub-default-hmac"
  ).trim();
}

function makeUnsubToken(id, email) {
  const payload = Buffer.from(JSON.stringify({ id: String(id), email: String(email).toLowerCase() })).toString("base64url");
  const sig = crypto.createHmac("sha256", getUnSubSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyUnsubToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", getUnSubSecret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch (_) {
    return null;
  }
}

function getSiteOrigin(req) {
  const configured = cleanStr(process.env.ARGUS_SITE_URL || "", 200);
  if (configured) return configured.replace(/\/$/, "");
  const host = cleanStr(req?.headers?.host || "", 120);
  if (host) {
    const proto = host.includes("localhost") || host.includes("127.0.0.1") ? "http" : "https";
    return `${proto}://${host}`;
  }
  return "https://argusnrl.vercel.app";
}

function verifyAdminPassword(req) {
  const expected = (process.env.ADMIN_DASHBOARD_PASSWORD || "").trim();
  if (!expected) return { ok: false, status: 503, error: "ADMIN_DASHBOARD_PASSWORD is not configured on the server." };
  const authHeader = String(req?.headers?.authorization || "");
  const headerPass = String(req?.headers?.["x-admin-password"] || "");
  const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : headerPass.trim();
  if (!provided) return { ok: false, status: 401, error: "Admin password required." };
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Invalid admin password." };
  }
  return { ok: true };
}

function getServiceAccountCreds() {
  const rawJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "").trim();
  if (rawJson) {
    try {
      const txt = rawJson.startsWith("{") ? rawJson : Buffer.from(rawJson, "base64").toString("utf8");
      const parsed = JSON.parse(txt);
      if (parsed.client_email && parsed.private_key) {
        return {
          client_email: parsed.client_email,
          private_key: parsed.private_key.replace(/\\n/g, "\n"),
        };
      }
    } catch (err) {
      console.warn("Invalid GOOGLE_SERVICE_ACCOUNT_JSON:", err.message);
    }
  }
  const email = (process.env.GOOGLE_CLIENT_EMAIL || "").trim();
  const key = (process.env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  if (email && key) {
    return { client_email: email, private_key: key };
  }
  return null;
}

function getSheetId() {
  return (process.env.GOOGLE_SHEET_ID || DEFAULT_SHEET_ID).trim();
}

async function getGoogleAccessToken(creds) {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.token && tokenCache.expiresAt > now + 60) {
    return tokenCache.token;
  }
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(
    JSON.stringify({
      iss: creds.client_email,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      exp: now + 3600,
      iat: now,
    })
  ).toString("base64url");
  const signingInput = `${header}.${claim}`;
  const sig = crypto.createSign("RSA-SHA256").update(signingInput).sign(creds.private_key, "base64url");
  const assertion = `${signingInput}.${sig}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`Google OAuth failed (${res.status}): ${data.error_description || data.error || "unknown"}`);
  }
  tokenCache = {
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3500),
  };
  return tokenCache.token;
}

function getLocalStorePath() {
  if (process.env.ARGUS_LOCAL_STORE_PATH) {
    return path.resolve(process.env.ARGUS_LOCAL_STORE_PATH);
  }
  return path.resolve(process.cwd(), ".local_bootcamp_store.json");
}

function readLocalStore() {
  const p = getLocalStorePath();
  if (!fs.existsSync(p)) {
    return { registrations: [], funnel: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    return {
      registrations: Array.isArray(parsed.registrations) ? parsed.registrations : [],
      funnel: Array.isArray(parsed.funnel) ? parsed.funnel : [],
    };
  } catch (_) {
    return { registrations: [], funnel: [] };
  }
}

function writeLocalStore(data) {
  const p = getLocalStorePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2), "utf8");
}

function rowArrayToObject(columns, arr) {
  const obj = {};
  columns.forEach((col, i) => {
    obj[col] = arr[i] !== undefined && arr[i] !== null ? String(arr[i]) : "";
  });
  return obj;
}

function objectToRowArray(columns, obj) {
  return columns.map((col) => (obj[col] !== undefined && obj[col] !== null ? String(obj[col]) : ""));
}

function colIndexToLetter(count) {
  let num = count;
  let letters = "";
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters || "A";
}

class BootcampStore {
  constructor() {
    this.creds = getServiceAccountCreds();
    this.sheetId = getSheetId();
    this.ensuredTabs = false;
  }

  getMode() {
    if (this.creds) return "google_sheets";
    if (process.env.VERCEL === "1" && !process.env.ARGUS_LOCAL_STORE_PATH) return "unconfigured";
    return "local_json";
  }

  async sheetsFetch(subPath, options = {}) {
    const token = await getGoogleAccessToken(this.creds);
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(this.sheetId)}${subPath}`;
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let json = {};
    try {
      json = JSON.parse(text);
    } catch (_) {}
    if (!res.ok) {
      throw new Error(`Sheets API (${res.status}): ${json?.error?.message || text.slice(0, 200)}`);
    }
    return json;
  }

  async ensureTabs() {
    if (this.getMode() !== "google_sheets" || this.ensuredTabs) return;
    const meta = await this.sheetsFetch("?fields=sheets.properties.title");
    const existing = new Set((meta.sheets || []).map((s) => s.properties.title));
    const requests = [];
    if (!existing.has(REG_TAB)) {
      requests.push({ addSheet: { properties: { title: REG_TAB } } });
    }
    if (!existing.has(FUNNEL_TAB)) {
      requests.push({ addSheet: { properties: { title: FUNNEL_TAB } } });
    }
    if (requests.length > 0) {
      await this.sheetsFetch(":batchUpdate", {
        method: "POST",
        body: JSON.stringify({ requests }),
      });
    }
    // Check header row on REG_TAB
    const regHead = await this.sheetsFetch(`/values/${encodeURIComponent(REG_TAB)}!A1:V1`);
    const firstRow = regHead.values?.[0] || [];
    if (firstRow[0] !== REG_COLUMNS[0] || firstRow.length < REG_COLUMNS.length) {
      await this.sheetsFetch(`/values/${encodeURIComponent(REG_TAB)}!A1:${colIndexToLetter(REG_COLUMNS.length)}1?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [REG_COLUMNS] }),
      });
    }
    const funnelHead = await this.sheetsFetch(`/values/${encodeURIComponent(FUNNEL_TAB)}!A1:I1`);
    const firstFunnel = funnelHead.values?.[0] || [];
    if (firstFunnel[0] !== FUNNEL_COLUMNS[0] || firstFunnel.length < FUNNEL_COLUMNS.length) {
      await this.sheetsFetch(`/values/${encodeURIComponent(FUNNEL_TAB)}!A1:${colIndexToLetter(FUNNEL_COLUMNS.length)}1?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [FUNNEL_COLUMNS] }),
      });
    }
    this.ensuredTabs = true;
  }

  async listRegistrations() {
    const mode = this.getMode();
    if (mode === "unconfigured") {
      throw new Error("Single source of truth not configured: set GOOGLE_SERVICE_ACCOUNT_JSON on Vercel.");
    }
    if (mode === "local_json") {
      return readLocalStore().registrations.map((r, idx) => ({ ...r, _rowNumber: idx + 2 }));
    }
    await this.ensureTabs();
    const res = await this.sheetsFetch(`/values/${encodeURIComponent(REG_TAB)}!A2:${colIndexToLetter(REG_COLUMNS.length)}`);
    const rows = res.values || [];
    return rows.map((arr, idx) => ({ ...rowArrayToObject(REG_COLUMNS, arr), _rowNumber: idx + 2 }));
  }

  async saveRegistrationRow(rowObj, existingRowNumber = null) {
    const mode = this.getMode();
    if (mode === "unconfigured") {
      throw new Error("Single source of truth not configured: set GOOGLE_SERVICE_ACCOUNT_JSON on Vercel.");
    }
    const cleanRow = {};
    REG_COLUMNS.forEach((c) => {
      cleanRow[c] = rowObj[c] !== undefined && rowObj[c] !== null ? String(rowObj[c]) : "";
    });
    if (mode === "local_json") {
      const store = readLocalStore();
      if (existingRowNumber !== null && existingRowNumber >= 2) {
        const arrIdx = existingRowNumber - 2;
        if (store.registrations[arrIdx]) {
          store.registrations[arrIdx] = cleanRow;
        } else {
          store.registrations.push(cleanRow);
          existingRowNumber = store.registrations.length + 1;
        }
      } else {
        store.registrations.push(cleanRow);
        existingRowNumber = store.registrations.length + 1;
      }
      writeLocalStore(store);
      return { ...cleanRow, _rowNumber: existingRowNumber };
    }
    await this.ensureTabs();
    const rowArr = objectToRowArray(REG_COLUMNS, cleanRow);
    const endCol = colIndexToLetter(REG_COLUMNS.length);
    if (existingRowNumber !== null && existingRowNumber >= 2) {
      await this.sheetsFetch(`/values/${encodeURIComponent(REG_TAB)}!A${existingRowNumber}:${endCol}${existingRowNumber}?valueInputOption=RAW`, {
        method: "PUT",
        body: JSON.stringify({ values: [rowArr] }),
      });
      return { ...cleanRow, _rowNumber: existingRowNumber };
    }
    const appended = await this.sheetsFetch(
      `/values/${encodeURIComponent(REG_TAB)}!A:${endCol}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        body: JSON.stringify({ values: [rowArr] }),
      }
    );
    const rangeMatch = String(appended?.updates?.updatedRange || "").match(/![A-Z]+(\d+):/);
    const rowNum = rangeMatch ? Number(rangeMatch[1]) : null;
    return { ...cleanRow, _rowNumber: rowNum };
  }

  async upsertOnSubmit(input) {
    const rows = await this.listRegistrations();
    const emailLower = input.email.toLowerCase();
    const existing = rows.find((r) => String(r.email || "").trim().toLowerCase() === emailLower);
    if (existing) {
      const updated = {
        ...existing,
        full_name: input.full_name || existing.full_name,
        phone: input.phone || existing.phone,
        school: input.school || existing.school,
        city: input.city || existing.city,
        class_year: input.class_year || existing.class_year,
        source: input.source || existing.source,
        utm_source: input.utm_source || existing.utm_source,
        utm_medium: input.utm_medium || existing.utm_medium,
        utm_campaign: input.utm_campaign || existing.utm_campaign,
        landing_path: input.landing_path || existing.landing_path,
        referrer: input.referrer || existing.referrer,
        notes: input.notes || existing.notes,
      };
      const saved = await this.saveRegistrationRow(updated, existing._rowNumber);
      return { duplicate: true, row: saved };
    }
    const now = new Date();
    const id = `ARG-${now.toISOString().slice(2, 10).replace(/-/g, "")}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
    const newRow = {
      id,
      created_at_ist: formatIst(now),
      full_name: input.full_name,
      email: emailLower,
      phone: input.phone,
      school: input.school,
      city: input.city,
      class_year: input.class_year,
      source: input.source,
      utm_source: input.utm_source,
      utm_medium: input.utm_medium,
      utm_campaign: input.utm_campaign,
      landing_path: input.landing_path,
      referrer: input.referrer,
      email_status: "queued",
      email_sent_at: "",
      email_provider_id: "",
      email_error: "",
      email_attempts: "0",
      whatsapp_clicked_at: "",
      unsubscribed: "false",
      notes: input.notes || "",
    };
    const saved = await this.saveRegistrationRow(newRow, null);
    return { duplicate: false, row: saved };
  }

  async updateRowPatch({ id, email }, patch) {
    const rows = await this.listRegistrations();
    const match = rows.find(
      (r) => (id && r.id === id) || (email && String(r.email || "").toLowerCase() === String(email).toLowerCase())
    );
    if (!match) return null;
    const merged = { ...match, ...patch };
    return this.saveRegistrationRow(merged, match._rowNumber);
  }

  async appendFunnelEvent(ev) {
    const mode = this.getMode();
    if (mode === "unconfigured") return false;
    const now = new Date();
    const clean = {
      timestamp_ist: formatIst(now),
      iso_ts: now.toISOString(),
      event_name: cleanStr(ev.event_name, 60),
      utm_source: cleanStr(ev.utm_source, 100),
      utm_medium: cleanStr(ev.utm_medium, 100),
      utm_campaign: cleanStr(ev.utm_campaign, 120),
      landing_path: cleanStr(ev.landing_path, 240),
      referrer: cleanStr(ev.referrer, 240),
      visitor_session: cleanStr(ev.visitor_session, 64),
    };
    if (mode === "local_json") {
      const store = readLocalStore();
      store.funnel.push(clean);
      writeLocalStore(store);
      return true;
    }
    await this.ensureTabs();
    const rowArr = objectToRowArray(FUNNEL_COLUMNS, clean);
    await this.sheetsFetch(
      `/values/${encodeURIComponent(FUNNEL_TAB)}!A:${colIndexToLetter(FUNNEL_COLUMNS.length)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        body: JSON.stringify({ values: [rowArr] }),
      }
    );
    return true;
  }

  async listFunnelEvents() {
    const mode = this.getMode();
    if (mode === "unconfigured") return [];
    if (mode === "local_json") {
      return readLocalStore().funnel;
    }
    await this.ensureTabs();
    const res = await this.sheetsFetch(`/values/${encodeURIComponent(FUNNEL_TAB)}!A2:${colIndexToLetter(FUNNEL_COLUMNS.length)}`);
    return (res.values || []).map((arr) => rowArrayToObject(FUNNEL_COLUMNS, arr));
  }
}

function buildConfirmationEmail(row, siteOrigin) {
  const unsubUrl = `${siteOrigin}/api/unsubscribe?token=${encodeURIComponent(makeUnsubToken(row.id, row.email))}`;
  const subject = "ARGUS Robotics Bootcamp — join the WhatsApp group";
  const text =
    `Hi ${row.full_name},\n\n` +
    `You're registered for the ARGUS Robotics Bootcamp — 20 to 25 December, online and free.\n\n` +
    `All updates, class links and the schedule will be posted in our WhatsApp community.\n` +
    `Join here: ${WHATSAPP_URL}\n\n` +
    `What we'll cover: robotics basics, programming, hardware, CAD, and putting it all\n` +
    `together into a working robot. A laptop and internet is all you need — no prior\n` +
    `experience required.\n\n` +
    `Any questions, just reply to this email.\n\n` +
    `See you on the 20th,\n` +
    `Team ARGUS\n\n` +
    `---\n` +
    `Registration ID: ${row.id}\n` +
    `Unsubscribe: ${unsubUrl}\n`;

  const html = `<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#F7F6F0;font-family:Arial,Helvetica,sans-serif;color:#0E0E0C;">
  <div style="max-width:580px;margin:0 auto;background:#FFFFFF;border:2.5px solid #0E0E0C;padding:28px;">
    <div style="font-family:monospace;font-size:11px;font-weight:700;letter-spacing:0.08em;color:#7D39EB;text-transform:uppercase;margin-bottom:10px;">
      TEAM ARGUS // BOOTCAMP CONFIRMATION
    </div>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55;">Hi <b>${escHtml(row.full_name)}</b>,</p>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.55;">
      You're registered for the <b>ARGUS Robotics Bootcamp</b> — <b>20 to 25 December</b>, online and free.
    </p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55;">
      All updates, class links and the schedule will be posted in our WhatsApp community.
    </p>
    <div style="margin:20px 0;">
      <a href="${escHtml(WHATSAPP_URL)}" style="display:inline-block;background:#C6FF33;color:#0E0E0C;border:2.5px solid #0E0E0C;padding:12px 20px;font-family:monospace;font-size:13px;font-weight:700;text-decoration:none;text-transform:uppercase;">
        Join WhatsApp Community &#10132;
      </a>
      <div style="margin-top:8px;font-size:12px;color:#555555;">
        Link: <a href="${escHtml(WHATSAPP_URL)}" style="color:#7D39EB;">${escHtml(WHATSAPP_URL)}</a>
      </div>
    </div>
    <p style="margin:0 0 14px;font-size:14.5px;line-height:1.55;">
      What we'll cover: robotics basics, programming, hardware, CAD, and putting it all together into a working robot. A laptop and internet is all you need — no prior experience required.
    </p>
    <p style="margin:0 0 16px;font-size:14.5px;line-height:1.55;">Any questions, just reply to this email.</p>
    <p style="margin:0 0 20px;font-size:15px;line-height:1.5;">
      See you on the 20th,<br><b>Team ARGUS</b>
    </p>
    <div style="border-top:1.5px solid #E5E3DA;padding-top:12px;font-family:monospace;font-size:11px;color:#666666;">
      Registration ID: ${escHtml(row.id)} &middot;
      <a href="${escHtml(unsubUrl)}" style="color:#666666;">One-click unsubscribe</a>
    </div>
  </div>
</body>
</html>`;

  return { subject, text, html, unsubUrl };
}

function getEmailProviderConfig() {
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const resendFrom = cleanStr(process.env.RESEND_FROM_EMAIL || `Team ARGUS <${OWNER_EMAIL}>`, 180);
  const smtpHost = (process.env.SMTP_HOST || "").trim();
  const smtpUser = (process.env.SMTP_USER || process.env.GMAIL_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || "").trim();
  const sendgridKey = (process.env.SENDGRID_API_KEY || "").trim();
  return { resendKey, resendFrom, smtpHost, smtpUser, smtpPass, sendgridKey };
}

async function rawSendEmail({ to, subject, text, html, unsubUrl }) {
  if (typeof global.__ARGUS_EMAIL_TRANSPORT_OVERRIDE === "function") {
    return global.__ARGUS_EMAIL_TRANSPORT_OVERRIDE({ to, subject, text, html, unsubUrl, ownerEmail: OWNER_EMAIL });
  }
  const cfg = getEmailProviderConfig();

  if (cfg.resendKey) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: cfg.resendFrom,
        to: [to],
        reply_to: OWNER_EMAIL,
        subject,
        html,
        text,
        headers: unsubUrl
          ? {
              "List-Unsubscribe": `<${unsubUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            }
          : undefined,
      }),
    });
    const bodyText = await res.text();
    let parsed = {};
    try {
      parsed = JSON.parse(bodyText);
    } catch (_) {}
    if (!res.ok) {
      throw new Error(`Resend (${res.status}): ${parsed.message || parsed.name || bodyText.slice(0, 200)}`);
    }
    return { provider: "resend", id: String(parsed.id || ""), raw: parsed };
  }

  if (cfg.sendgridKey) {
    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.sendgridKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: { email: OWNER_EMAIL, name: "Team ARGUS" },
        reply_to: { email: OWNER_EMAIL, name: "Team ARGUS" },
        subject,
        content: [
          { type: "text/plain", value: text },
          { type: "text/html", value: html },
        ],
        headers: unsubUrl
          ? {
              "List-Unsubscribe": `<${unsubUrl}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            }
          : undefined,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`SendGrid (${res.status}): ${errText.slice(0, 200)}`);
    }
    return {
      provider: "sendgrid",
      id: res.headers.get("x-message-id") || `sg-${Date.now()}`,
      raw: { status: res.status },
    };
  }

  if (cfg.smtpUser && cfg.smtpPass) {
    const transporter = cfg.smtpHost
      ? nodemailer.createTransport({
          host: cfg.smtpHost,
          port: Number(process.env.SMTP_PORT || 465),
          secure: String(process.env.SMTP_SECURE || "true") !== "false",
          auth: { user: cfg.smtpUser, pass: cfg.smtpPass },
        })
      : nodemailer.createTransport({
          service: "gmail",
          auth: { user: cfg.smtpUser, pass: cfg.smtpPass },
        });
    const info = await transporter.sendMail({
      from: `"Team ARGUS" <${cfg.smtpUser}>`,
      to,
      replyTo: OWNER_EMAIL,
      subject,
      text,
      html,
      headers: unsubUrl
        ? {
            "List-Unsubscribe": `<${unsubUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : undefined,
    });
    return { provider: "smtp", id: String(info.messageId || ""), raw: { messageId: info.messageId, response: info.response } };
  }

  throw new Error("No email provider configured (set RESEND_API_KEY, SENDGRID_API_KEY, or GMAIL_USER + GMAIL_APP_PASSWORD).");
}

function enqueueSequential(fn) {
  const next = sendChain.then(fn, fn);
  sendChain = next.catch(() => {});
  return next;
}

function pruneAndCheckHourlyLimit(maxPerHour = 95) {
  const cutoff = Date.now() - 3600_000;
  while (sentTimestampsHour.length && sentTimestampsHour[0] < cutoff) {
    sentTimestampsHour.shift();
  }
  return sentTimestampsHour.length < maxPerHour;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendAndRecordForRow(store, row, siteOrigin, { backoffBaseMs = 500 } = {}) {
  if (String(row.unsubscribed || "").toLowerCase() === "true") {
    return store.saveRegistrationRow(
      {
        ...row,
        email_error: "Skipped: recipient unsubscribed",
      },
      row._rowNumber
    );
  }

  return enqueueSequential(async () => {
    if (!pruneAndCheckHourlyLimit(95)) {
      return store.saveRegistrationRow(
        {
          ...row,
          email_status: "queued",
          email_error: "Hourly send limit (<100/hr) reached; queued for retry",
        },
        row._rowNumber
      );
    }

    const emailMsg = buildConfirmationEmail(row, siteOrigin);
    let attempts = Number(row.email_attempts || 0);
    let lastError = "";
    const maxTries = 3;

    for (let i = 0; i < maxTries; i++) {
      attempts += 1;
      try {
        const result = await rawSendEmail({
          to: row.email,
          subject: emailMsg.subject,
          text: emailMsg.text,
          html: emailMsg.html,
          unsubUrl: emailMsg.unsubUrl,
        });
        sentTimestampsHour.push(Date.now());
        return store.saveRegistrationRow(
          {
            ...row,
            email_status: "sent",
            email_sent_at: formatIst(new Date()),
            email_provider_id: String(result.id || `${result.provider}-${Date.now()}`),
            email_error: "",
            email_attempts: String(attempts),
          },
          row._rowNumber
        );
      } catch (err) {
        lastError = cleanStr(err?.message || String(err), 280);
        if (i < maxTries - 1 && backoffBaseMs > 0) {
          await sleep(backoffBaseMs * Math.pow(2, i));
        }
      }
    }

    return store.saveRegistrationRow(
      {
        ...row,
        email_status: "failed",
        email_error: lastError || "Unknown email error",
        email_attempts: String(attempts),
      },
      row._rowNumber
    );
  });
}

function summarizeWindow(rows, funnel, windowDays, nowMs) {
  const cutoffMs = nowMs - windowDays * 86400_000;
  const fWin = funnel.filter((e) => parseIstStringToMs(e.iso_ts || e.timestamp_ist) >= cutoffMs);
  const rWin = rows.filter((r) => parseIstStringToMs(r.created_at_ist) >= cutoffMs);

  const uniqueVisitors = new Set(
    fWin.filter((e) => e.event_name === "page_view").map((e) => e.visitor_session || `${e.landing_path}:${e.timestamp_ist.slice(0, 13)}`)
  ).size;
  const pageViews = fWin.filter((e) => e.event_name === "page_view").length;
  const formViews = fWin.filter((e) => e.event_name === "registration_form_view").length;
  const formStarts = fWin.filter((e) => e.event_name === "registration_started").length;
  const submissions = rWin.length;
  const denom = formViews > 0 ? formViews : Math.max(uniqueVisitors, pageViews, 0);
  const conversionRate = denom > 0 ? Number(((submissions / denom) * 100).toFixed(1)) : 0;

  return {
    windowDays,
    visitors: Math.max(uniqueVisitors, pageViews > 0 ? 1 : 0),
    pageViews,
    formViews,
    formStarts,
    submissions,
    conversionRate,
  };
}

async function computeDashboardAndDigestData(store, now = new Date()) {
  const [rows, funnel] = await Promise.all([store.listRegistrations(), store.listFunnelEvents()]);
  const nowMs = now.getTime();
  const win7 = summarizeWindow(rows, funnel, 7, nowMs);
  const win30 = summarizeWindow(rows, funnel, 30, nowMs);

  const total = rows.length;
  const sent = rows.filter((r) => r.email_status === "sent").length;
  const failed = rows.filter((r) => r.email_status === "failed").length;
  const queued = rows.filter((r) => r.email_status === "queued").length;
  const bounced = rows.filter((r) => r.email_status === "bounced").length;
  const whatsappClicks = rows.filter((r) => Boolean(String(r.whatsapp_clicked_at || "").trim())).length;
  const unsubscribed = rows.filter((r) => String(r.unsubscribed || "").toLowerCase() === "true").length;

  // Attribution breakdown joined on utm_source and referrer (zero PII)
  const sourceMap = new Map();
  const ensureSource = (utm, ref) => {
    const key = `${utm || "(direct)"}|||${ref || "(direct)"}`;
    if (!sourceMap.has(key)) {
      sourceMap.set(key, {
        utm_source: utm || "(direct)",
        referrer: ref || "(direct)",
        visitors: 0,
        form_starts: 0,
        registrations: 0,
        sent: 0,
        whatsapp_clicks: 0,
      });
    }
    return sourceMap.get(key);
  };

  funnel.forEach((ev) => {
    const bucket = ensureSource(ev.utm_source, ev.referrer);
    if (ev.event_name === "page_view") bucket.visitors += 1;
    if (ev.event_name === "registration_started") bucket.form_starts += 1;
  });

  rows.forEach((r) => {
    const bucket = ensureSource(r.utm_source || r.source, r.referrer);
    bucket.registrations += 1;
    if (r.email_status === "sent") bucket.sent += 1;
    if (r.whatsapp_clicked_at) bucket.whatsapp_clicks += 1;
  });

  const breakdown = Array.from(sourceMap.values()).sort((a, b) => b.registrations - a.registrations || b.visitors - a.visitors);

  // Yesterday summary (in IST)
  const yestDate = new Date(nowMs - 86400_000);
  const yestKey = getIstDateKey(yestDate);
  const yesterdayVisitors = funnel.filter(
    (e) => e.event_name === "page_view" && String(e.timestamp_ist || "").startsWith(yestKey)
  ).length;
  const yesterdayNewRegs = rows.filter((r) => String(r.created_at_ist || "").startsWith(yestKey)).length;

  const topTwoSources = breakdown
    .filter((b) => b.registrations > 0 || b.visitors > 0)
    .slice(0, 2);

  return {
    generatedAtIst: formatIst(now),
    sheetUrl: `https://docs.google.com/spreadsheets/d/${getSheetId()}/edit`,
    storeMode: store.getMode(),
    summary: { total, sent, failed, queued, bounced, whatsappClicks, unsubscribed },
    windows: { last7d: win7, last30d: win30 },
    yesterday: {
      dateIst: yestKey,
      visitors: yesterdayVisitors,
      newRegistrations: yesterdayNewRegs,
    },
    topTwoSources,
    breakdown,
    recentFunnelEvents: funnel.slice(-25).reverse(),
    analytics: {
      measurementId: "G-Z77ZGJ6YNR",
      firebaseProjectId: "irtiqa-4a015",
      totalEventsLogged: funnel.length,
    },
    rows,
  };
}

function rowsToCsv(rows) {
  const escCsv = (val) => {
    const s = String(val === undefined || val === null ? "" : val);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = REG_COLUMNS.join(",");
  const lines = rows.map((r) => REG_COLUMNS.map((c) => escCsv(r[c])).join(","));
  return [header, ...lines].join("\r\n");
}

module.exports = {
  WHATSAPP_URL,
  OWNER_EMAIL,
  DEFAULT_SHEET_ID,
  REG_TAB,
  FUNNEL_TAB,
  REG_COLUMNS,
  BootcampStore,
  cleanStr,
  escHtml,
  formatIst,
  normalizePhoneIndia,
  validateEmail,
  validateRegistrationInput,
  getClientIp,
  checkRateLimit,
  makeUnsubToken,
  verifyUnsubToken,
  getSiteOrigin,
  verifyAdminPassword,
  rawSendEmail,
  sendAndRecordForRow,
  computeDashboardAndDigestData,
  rowsToCsv,
  resetTestState() {
    ipHits.clear();
    sentTimestampsHour.length = 0;
  },
};
