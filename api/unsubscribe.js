const { BootcampStore, verifyUnsubToken, escHtml } = require("./_lib/bootcamp-core");

module.exports = async (req, res) => {
  const urlObj = new URL(req.url || "/api/unsubscribe", "http://localhost");
  const token = urlObj.searchParams.get("token") || req.body?.token || "";
  const decoded = verifyUnsubToken(token);

  if (!decoded || (!decoded.id && !decoded.email)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(400).send(
      `<!doctype html><html><body style="font-family:monospace;padding:36px;background:#F7F6F0;color:#0E0E0C;">
        <div style="max-width:520px;margin:0 auto;border:2.5px solid #0E0E0C;background:#fff;padding:24px;">
          <h2 style="margin-top:0;">Invalid Unsubscribe Link</h2>
          <p>This unsubscribe token is missing or invalid.</p>
        </div></body></html>`
    );
  }

  const store = new BootcampStore();
  let updated = null;
  try {
    updated = await store.updateRowPatch(
      { id: decoded.id, email: decoded.email },
      { unsubscribed: "true" }
    );
  } catch (err) {
    return res.status(500).send(`Unsubscribe error: ${escHtml(err.message)}`);
  }

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  return res.status(200).send(
    `<!doctype html><html><body style="font-family:monospace;padding:36px;background:#F7F6F0;color:#0E0E0C;">
      <div style="max-width:520px;margin:0 auto;border:2.5px solid #0E0E0C;box-shadow:6px 6px 0 #0E0E0C;background:#fff;padding:24px;">
        <div style="background:#C6FF33;display:inline-block;padding:4px 8px;border:2px solid #0E0E0C;font-weight:700;margin-bottom:12px;">UNSUBSCRIBED</div>
        <h2 style="margin:0 0 10px;">You are unsubscribed.</h2>
        <p style="line-height:1.5;">Future automated bootcamp emails to <b>${escHtml(updated?.email || decoded.email)}</b> have been stopped cleanly.</p>
        <p style="margin-bottom:0;"><a href="/" style="color:#7D39EB;font-weight:700;">← Return to ARGUS</a></p>
      </div></body></html>`
  );
};
