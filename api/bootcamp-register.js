const {
  WHATSAPP_URL,
  OWNER_EMAIL,
  BootcampStore,
  cleanStr,
  formatIst,
  validateEmail,
  validateRegistrationInput,
  getClientIp,
  checkRateLimit,
  getSiteOrigin,
  rawSendEmail,
  sendAndRecordForRow,
} = require("./_lib/bootcamp-core");

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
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

  const store = new BootcampStore();

  // Resend bounce webhook support
  if (body.type === "email.bounced" && body.data?.to) {
    try {
      const targetEmail = String(Array.isArray(body.data.to) ? body.data.to[0] : body.data.to).toLowerCase();
      await store.updateRowPatch(
        { email: targetEmail },
        {
          email_status: "bounced",
          email_error: cleanStr(body.data.bounce?.message || "Email bounced", 240),
        }
      );
      return res.status(200).json({ ok: true, handled: "bounce" });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  // Zero-PII Analytics funnel event storage (joins on UTM + referrer only)
  if (body.kind === "funnel_event") {
    try {
      await store.appendFunnelEvent({
        event_name: body.event_name,
        utm_source: body.utm_source,
        utm_medium: body.utm_medium,
        utm_campaign: body.utm_campaign,
        landing_path: body.landing_path,
        referrer: body.referrer,
        visitor_session: body.visitor_session,
      });
      return res.status(200).json({ ok: true });
    } catch (_) {
      return res.status(200).json({ ok: false });
    }
  }

  // Record WhatsApp group button click onto the same registration row
  if (body.kind === "whatsapp_click") {
    const id = cleanStr(body.id, 60);
    const email = cleanStr(body.email, 160).toLowerCase();
    if (!id && !email) {
      return res.status(400).json({ ok: false, error: "Missing registrant id or email" });
    }
    try {
      const updated = await store.updateRowPatch(
        { id, email },
        { whatsapp_clicked_at: formatIst(new Date()) }
      );
      return res.status(200).json({ ok: true, updated: Boolean(updated), whatsapp_clicked_at: updated?.whatsapp_clicked_at || "" });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  }

  // General contact enquiry
  if (body.kind === "contact") {
    const name = cleanStr(body.name, 100);
    const emailCheck = validateEmail(body.email);
    const enquiryType = cleanStr(body.enquiryType || "General", 60);
    const message = String(body.message || "").trim().slice(0, 2000);
    if (!name || !emailCheck.ok || !message) {
      return res.status(400).json({ ok: false, error: "Please complete all required contact fields." });
    }
    let emailSent = false;
    try {
      await rawSendEmail({
        to: OWNER_EMAIL,
        subject: `[ARGUS Contact] ${enquiryType} from ${name}`,
        text: `Name: ${name}\nEmail: ${emailCheck.email}\nEnquiry Type: ${enquiryType}\n\nMessage:\n${message}`,
        html: `<p><b>Name:</b> ${name}<br><b>Email:</b> ${emailCheck.email}<br><b>Enquiry:</b> ${enquiryType}</p><p>${message}</p>`,
      });
      emailSent = true;
    } catch (err) {
      console.warn("Contact notify error:", err.message);
    }
    return res.status(200).json({ ok: true, emailSent });
  }

  // STEP 1: Honeypot & Rate limit (5 submissions per IP per hour)
  if (String(body.company_website || "").trim()) {
    return res.status(200).json({ ok: true, id: "ARG-OK", duplicate: false, email_status: "sent", whatsappUrl: WHATSAPP_URL });
  }

  const clientIp = getClientIp(req);
  const rl = checkRateLimit(clientIp, 5);
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: "Too many submissions from this IP. Please wait before trying again.",
    });
  }

  const check = validateRegistrationInput(body);
  if (!check.ok) {
    return res.status(400).json({
      ok: false,
      error: check.error,
      errors: check.errors,
    });
  }

  // STEP 2: Store row BEFORE anything else (dedupe on email without creating duplicate row or sending 2nd email)
  let storeResult;
  try {
    storeResult = await store.upsertOnSubmit(check.data);
  } catch (err) {
    return res.status(503).json({
      ok: false,
      error: cleanStr(err.message, 220),
    });
  }

  let finalRow = storeResult.row;
  const siteOrigin = getSiteOrigin(req);

  // STEP 3: Send confirmation email ONLY on brand-new registrations
  if (!storeResult.duplicate) {
    finalRow = await sendAndRecordForRow(store, finalRow, siteOrigin);
  }

  return res.status(200).json({
    ok: true,
    id: finalRow.id,
    duplicate: storeResult.duplicate,
    email_status: finalRow.email_status,
    email_error: finalRow.email_error || "",
    whatsappUrl: WHATSAPP_URL,
    row: {
      id: finalRow.id,
      created_at_ist: finalRow.created_at_ist,
      full_name: finalRow.full_name,
      email: finalRow.email,
      email_status: finalRow.email_status,
    },
  });
};
