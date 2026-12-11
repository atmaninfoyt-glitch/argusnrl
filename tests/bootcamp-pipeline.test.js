const assert = require("assert");
const fs = require("fs");
const path = require("path");
const os = require("os");

const tmpStore = path.join(os.tmpdir(), `argus_test_store_${Date.now()}.json`);
process.env.ARGUS_LOCAL_STORE_PATH = tmpStore;
process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-secret-2026";
process.env.CRON_SECRET = "test-cron-secret";

const core = require("../api/_lib/bootcamp-core");
const registerHandler = require("../api/bootcamp-register");
const dbHandler = require("../api/bootcamp-db");
const adminHandler = require("../api/admin-bootcamp");
const digestHandler = require("../api/cron-digest");
const unsubscribeHandler = require("../api/unsubscribe");

function mockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(obj) {
      this.body = obj;
      return this;
    },
    send(val) {
      this.body = val;
      return this;
    },
    end() {
      return this;
    },
  };
}

async function runTests() {
  core.resetTestState();
  const sentEmails = [];
  let failEmailNext = false;

  global.__ARGUS_EMAIL_TRANSPORT_OVERRIDE = async ({ to, subject, text, html, unsubUrl, ownerEmail }) => {
    if (failEmailNext) throw new Error("Simulated Resend 403 Invalid API Key");
    const msgId = `msg_${sentEmails.length + 1}`;
    sentEmails.push({ to, subject, text, html, unsubUrl, ownerEmail, id: msgId });
    return { provider: "mock_resend", id: msgId, raw: { id: msgId } };
  };

  console.log("1. Testing valid registration + store + zero confirmation email...");
  const res1 = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: { host: "argusnrl.vercel.app", "x-forwarded-for": "10.0.0.1" },
      body: {
        full_name: "Rohan Sharma",
        email: "rohan.sharma@example.com",
        phone: "9876543210",
        school: "Kendriya Vidyalaya",
        city: "New Delhi",
        class_year: "Class 11",
        utm_source: "test",
        utm_medium: "qr",
        utm_campaign: "dec_bootcamp",
        landing_path: "/?utm_source=test&utm_medium=qr",
        referrer: "https://instagram.com/",
      },
    },
    res1
  );
  assert.strictEqual(res1.statusCode, 200);
  assert.strictEqual(res1.body.ok, true);
  assert.strictEqual(res1.body.duplicate, false);
  assert.strictEqual(res1.body.email_status, "queued");
  assert.strictEqual(res1.body.whatsappUrl, core.WHATSAPP_URL);
  assert.strictEqual(sentEmails.length, 0);

  console.log("2. Testing duplicate email suppression (no 2nd row, 0 emails)...");
  const resDup = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: { host: "argusnrl.vercel.app", "x-forwarded-for": "10.0.0.2" },
      body: {
        full_name: "Rohan K Sharma",
        email: "ROHAN.SHARMA@example.com",
        phone: "+91 98765 43210",
        school: "KV Rohini",
        city: "Delhi",
        class_year: "Class 11",
      },
    },
    resDup
  );
  assert.strictEqual(resDup.statusCode, 200);
  assert.strictEqual(resDup.body.duplicate, true);
  assert.strictEqual(resDup.body.id, res1.body.id);
  assert.strictEqual(sentEmails.length, 0);

  console.log("3. Testing validation (disposable email, bad phone) & WhatsApp click & UTM funnel...");
  const resBadEmail = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.3" },
      body: { full_name: "Bot", email: "spam@yopmail.com", phone: "9876543210" },
    },
    resBadEmail
  );
  assert.strictEqual(resBadEmail.statusCode, 400);

  const resBadPhone = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.4" },
      body: { full_name: "User", email: "user@example.com", phone: "12345" },
    },
    resBadPhone
  );
  assert.strictEqual(resBadPhone.statusCode, 400);

  // Funnel + WhatsApp click
  const resFunnel = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: {},
      body: {
        kind: "funnel_event",
        event_name: "page_view",
        utm_source: "test",
        utm_medium: "qr",
        landing_path: "/?utm_source=test&utm_medium=qr",
        referrer: "https://instagram.com/",
        visitor_session: "vs_test1",
      },
    },
    resFunnel
  );
  assert.strictEqual(resFunnel.statusCode, 200);

  const resWa = mockRes();
  await registerHandler(
    {
      method: "POST",
      headers: {},
      body: { kind: "whatsapp_click", id: res1.body.id, email: "rohan.sharma@example.com" },
    },
    resWa
  );
  assert.strictEqual(resWa.statusCode, 200);
  assert.strictEqual(resWa.body.updated, true);

  console.log("4. Testing Prisma Postgres bootcamp-db endpoint (unconfigured skip + mock upsert)...");
  const dbSkip = mockRes();
  await dbHandler(
    {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.6" },
      body: {
        full_name: "Prisma Skip",
        email: "prismaskip@example.com",
        phone: "9876543210",
      },
    },
    dbSkip
  );
  assert.strictEqual(dbSkip.statusCode, 200);
  assert.strictEqual(dbSkip.body.skipped, true);

  const pgRows = new Map();
  global.__ARGUS_PRISMA_OVERRIDE = {
    bootcampRegistration: {
      async findUnique({ where }) {
        return pgRows.get(where.email) || null;
      },
      async upsert({ where, update, create }) {
        const prev = pgRows.get(where.email);
        const rec = prev ? { ...prev, ...update } : { id: "pg_1", ...create };
        pgRows.set(where.email, rec);
        return rec;
      },
    },
  };
  const dbOk1 = mockRes();
  await dbHandler(
    {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.7" },
      body: { full_name: "Ananya Verma", email: "ananya@example.com", phone: "919988776655", school: "DPS", city: "Noida", class_year: "Class 12" },
    },
    dbOk1
  );
  assert.strictEqual(dbOk1.statusCode, 200);
  assert.strictEqual(dbOk1.body.ok, true);
  assert.strictEqual(dbOk1.body.duplicate, false);

  const dbOk2 = mockRes();
  await dbHandler(
    {
      method: "POST",
      headers: { "x-forwarded-for": "10.0.0.8" },
      body: { full_name: "Ananya Verma Updated", email: "ANANYA@example.com", phone: "919988776655", school: "DPS", city: "Noida", class_year: "Class 12" },
    },
    dbOk2
  );
  assert.strictEqual(dbOk2.statusCode, 200);
  assert.strictEqual(dbOk2.body.ok, true);
  assert.strictEqual(dbOk2.body.duplicate, true);
  assert.strictEqual(pgRows.size, 1);
  delete global.__ARGUS_PRISMA_OVERRIDE;
  assert.strictEqual(sentEmails.length, 0);

  console.log("5. Testing dashboard stats + daily digest match + CSV export...");
  const adminGet = mockRes();
  await adminHandler(
    {
      method: "GET",
      url: "/api/admin-bootcamp",
      headers: { "x-admin-password": "test-admin-secret-2026" },
    },
    adminGet
  );
  assert.strictEqual(adminGet.statusCode, 200);
  assert.strictEqual(adminGet.body.summary.total, 1);
  assert.strictEqual(adminGet.body.summary.queued, 1);
  assert.strictEqual(adminGet.body.summary.sent, 0);
  assert.strictEqual(adminGet.body.summary.whatsappClicks, 1);
  assert.strictEqual(adminGet.body.rows[0].utm_source, "test");
  assert.strictEqual(adminGet.body.rows[0].utm_medium, "qr");

  const csvRes = mockRes();
  await adminHandler(
    {
      method: "GET",
      url: "/api/admin-bootcamp?format=csv",
      headers: { "x-admin-password": "test-admin-secret-2026" },
    },
    csvRes
  );
  assert.strictEqual(csvRes.statusCode, 200);
  assert(String(csvRes.headers["content-type"]).includes("text/csv"));
  assert(csvRes.body.startsWith(core.REG_COLUMNS.join(",")));

  const digestRes = mockRes();
  await digestHandler(
    {
      method: "GET",
      headers: { authorization: "Bearer test-cron-secret" },
    },
    digestRes
  );
  assert.strictEqual(digestRes.statusCode, 200);
  assert.strictEqual(digestRes.body.digest.cumulativeTotal, adminGet.body.summary.total);
  assert.strictEqual(digestRes.body.digest.sent, adminGet.body.summary.sent);
  assert.strictEqual(digestRes.body.digest.whatsappClicks, adminGet.body.summary.whatsappClicks);

  console.log("6. Testing one-click unsubscribe + resend block...");
  const tok = core.makeUnsubToken(res1.body.id, "rohan.sharma@example.com");
  const unsubRes = mockRes();
  await unsubscribeHandler({ url: `/api/unsubscribe?token=${encodeURIComponent(tok)}`, body: {} }, unsubRes);
  assert.strictEqual(unsubRes.statusCode, 200);
  assert(unsubRes.body.includes("You are unsubscribed."));

  const beforeSent = sentEmails.length;
  const blockedResend = mockRes();
  await adminHandler(
    {
      method: "POST",
      headers: { "x-admin-password": "test-admin-secret-2026" },
      body: { action: "resend", id: res1.body.id },
    },
    blockedResend
  );
  assert.strictEqual(sentEmails.length, beforeSent);
  assert.strictEqual(blockedResend.body.row.unsubscribed, "true");

  console.log("ALL 6 PIPELINE ACCEPTANCE CHECKS PASSED CLEANLY!");
}

runTests()
  .catch((err) => {
    console.error("TEST FAILURE:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    try { fs.unlinkSync(tmpStore); } catch (_) {}
    delete global.__ARGUS_EMAIL_TRANSPORT_OVERRIDE;
  });
