const {
  OWNER_EMAIL,
  BootcampStore,
  cleanStr,
  formatIst,
  verifyAdminPassword,
  getSiteOrigin,
  rawSendEmail,
  sendAndRecordForRow,
  computeDashboardAndDigestData,
  rowsToCsv,
} = require("./_lib/bootcamp-core");
const { sendDigestReport } = require("./cron-digest");

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(204).end();
  }

  const auth = verifyAdminPassword(req);
  if (!auth.ok) {
    return res.status(auth.status).json({ ok: false, error: auth.error });
  }

  const store = new BootcampStore();

  if (req.method === "GET") {
    try {
      const data = await computeDashboardAndDigestData(store, new Date());
      const urlObj = new URL(req.url || "/api/admin-bootcamp", "http://localhost");
      if (urlObj.searchParams.get("format") === "csv") {
        const csv = rowsToCsv(data.rows);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="argus-bootcamp-registrations.csv"');
        return res.status(200).send(csv);
      }
      return res.status(200).json({ ok: true, ...data });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return res.status(400).json({ ok: false, error: "Invalid JSON payload" });
    }
  }
  if (!body || typeof body !== "object") {
    return res.status(400).json({ ok: false, error: "Missing request body" });
  }

  const action = cleanStr(body.action, 40);
  const siteOrigin = getSiteOrigin(req);

  try {
    if (action === "resend") {
      const id = cleanStr(body.id, 60);
      const rows = await store.listRegistrations();
      const target = rows.find((r) => r.id === id);
      if (!target) {
        return res.status(404).json({ ok: false, error: "Registrant row not found." });
      }
      const updated = await sendAndRecordForRow(store, target, siteOrigin);
      return res.status(200).json({ ok: true, row: updated });
    }

    if (action === "resend_all_failed") {
      const rows = await store.listRegistrations();
      const failedRows = rows.filter(
        (r) => r.email_status === "failed" && String(r.unsubscribed || "").toLowerCase() !== "true"
      );
      const results = [];
      for (const row of failedRows) {
        const updated = await sendAndRecordForRow(store, row, siteOrigin);
        results.push({ id: updated.id, email: updated.email, email_status: updated.email_status, email_error: updated.email_error });
      }
      return res.status(200).json({ ok: true, processed: results.length, results });
    }

    if (action === "test_email") {
      const to = cleanStr(body.to || OWNER_EMAIL, 160);
      try {
        const result = await rawSendEmail({
          to,
          subject: "ARGUS Robotics Bootcamp — admin test email",
          text: `Test email triggered from /admin/bootcamp at ${formatIst(new Date())}.\nReply-To: ${OWNER_EMAIL}`,
          html: `<p><b>ARGUS Admin Test Email</b></p><p>Timestamp: ${formatIst(new Date())}</p><p>Reply-To: ${OWNER_EMAIL}</p>`,
        });
        return res.status(200).json({ ok: true, response: result });
      } catch (err) {
        return res.status(200).json({ ok: false, error: err.message });
      }
    }

    if (action === "send_digest") {
      const result = await sendDigestReport(store);
      return res.status(200).json({ ok: true, ...result });
    }

    return res.status(400).json({ ok: false, error: "Unsupported admin action." });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
};
