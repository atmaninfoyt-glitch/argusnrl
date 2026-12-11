const {
  OWNER_EMAIL,
  BootcampStore,
  verifyAdminPassword,
  rawSendEmail,
  computeDashboardAndDigestData,
} = require("./_lib/bootcamp-core");

async function sendDigestReport(store, now = new Date()) {
  const data = await computeDashboardAndDigestData(store, now);
  const s = data.summary;
  const topLines =
    data.topTwoSources.length > 0
      ? data.topTwoSources
          .map((src, i) => `${i + 1}. ${src.utm_source} (${src.referrer}) — ${src.registrations} regs, ${src.visitors} visitors`)
          .join("\n")
      : "No attributed sources yet.";

  const subject = `[ARGUS Bootcamp Digest] ${data.yesterday.newRegistrations} new · ${s.total} total (${data.yesterday.dateIst})`;
  const text =
    `ARGUS Robotics Bootcamp — Daily Summary (${data.generatedAtIst})\n` +
    `--------------------------------------------------------------\n` +
    `Yesterday's visitors (${data.yesterday.dateIst}): ${data.yesterday.visitors}\n` +
    `Yesterday's new registrations: ${data.yesterday.newRegistrations}\n` +
    `Cumulative total registrations: ${s.total}\n` +
    `Emails sent: ${s.sent}\n` +
    `Emails failed: ${s.failed}\n` +
    `WhatsApp link clicks: ${s.whatsappClicks}\n\n` +
    `Top 2 sources:\n${topLines}\n\n` +
    `Sheet: ${data.sheetUrl}\n`;

  const html = `<!doctype html>
<html><body style="font-family:monospace;background:#F7F6F0;padding:20px;color:#0E0E0C;">
  <div style="max-width:560px;background:#FFFFFF;border:2.5px solid #0E0E0C;padding:22px;">
    <div style="font-weight:700;color:#7D39EB;margin-bottom:8px;">ARGUS BOOTCAMP DAILY DIGEST // ${data.yesterday.dateIst}</div>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">Yesterday's Visitors</td><td style="text-align:right;font-weight:700;">${data.yesterday.visitors}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">Yesterday's New Registrations</td><td style="text-align:right;font-weight:700;">${data.yesterday.newRegistrations}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">Cumulative Total</td><td style="text-align:right;font-weight:700;">${s.total}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">Emails Sent</td><td style="text-align:right;font-weight:700;">${s.sent}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">Emails Failed</td><td style="text-align:right;font-weight:700;">${s.failed}</td></tr>
      <tr><td style="padding:6px 0;border-bottom:1px solid #ddd;">WhatsApp Link Clicks</td><td style="text-align:right;font-weight:700;">${s.whatsappClicks}</td></tr>
    </table>
    <div style="font-weight:700;margin-bottom:6px;">TOP TWO SOURCES</div>
    <pre style="margin:0 0 14px;white-space:pre-wrap;font-size:12px;">${topLines}</pre>
    <a href="${data.sheetUrl}" style="display:inline-block;background:#C6FF33;color:#0E0E0C;border:2px solid #0E0E0C;padding:8px 14px;text-decoration:none;font-weight:700;">Open Bootcamp Sheet ↗</a>
  </div>
</body></html>`;

  const providerResp = await rawSendEmail({
    to: OWNER_EMAIL,
    subject,
    text,
    html,
  });

  return {
    digest: {
      dateIst: data.yesterday.dateIst,
      yesterdayVisitors: data.yesterday.visitors,
      yesterdayNewRegistrations: data.yesterday.newRegistrations,
      cumulativeTotal: s.total,
      sent: s.sent,
      failed: s.failed,
      whatsappClicks: s.whatsappClicks,
      topTwoSources: data.topTwoSources,
    },
    provider: providerResp,
  };
}

async function handler(req, res) {
  const cronSecret = (process.env.CRON_SECRET || "").trim();
  const authHeader = String(req?.headers?.authorization || "");
  const isCronAuth = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);
  const isAdmin = verifyAdminPassword(req).ok;

  if (!isCronAuth && !isAdmin) {
    return res.status(401).json({ ok: false, error: "Unauthorized digest trigger." });
  }

  try {
    const store = new BootcampStore();
    const out = await sendDigestReport(store, new Date());
    return res.status(200).json({ ok: true, ...out });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
}

handler.sendDigestReport = sendDigestReport;
module.exports = handler;
