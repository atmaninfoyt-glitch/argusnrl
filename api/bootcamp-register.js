const nodemailer = require("nodemailer");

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

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || "").trim());
}

function createTransporter() {
  const host = (process.env.SMTP_HOST || "").trim();
  const user = (process.env.SMTP_USER || process.env.GMAIL_USER || "").trim();
  const pass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || "").trim();
  if (!user || !pass) return null;

  if (host) {
    return {
      user,
      transporter: nodemailer.createTransport({
        host,
        port: Number(process.env.SMTP_PORT || 465),
        secure: String(process.env.SMTP_SECURE || "true") !== "false",
        auth: { user, pass },
      }),
    };
  }

  return {
    user,
    transporter: nodemailer.createTransport({
      service: "gmail",
      auth: { user, pass },
    }),
  };
}

async function saveBootcampToFirestore(record) {
  const projectId = (process.env.ARGUS_FB_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || "").trim();
  if (!projectId) return false;
  const apiKey = (process.env.ARGUS_FB_API_KEY || process.env.FIREBASE_API_KEY || "").trim();

  const endpoint = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/bootcamp_registrations${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ""}`;
  const docBody = {
    fields: {
      regId: { stringValue: record.regId },
      name: { stringValue: record.name },
      phone: { stringValue: record.phone },
      email: { stringValue: record.email },
      school: { stringValue: record.school },
      grade: { stringValue: record.grade },
      city: { stringValue: record.city },
      level: { stringValue: record.level },
      interest: { stringValue: record.interest },
      goal: { stringValue: record.goal || "" },
      bootcamp: { stringValue: record.bootcamp },
      submittedAt: { stringValue: record.submittedAt },
      source: { stringValue: "argusnrl.vercel.app" },
    },
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(docBody),
  });
  return res.ok;
}

function buildStudentEmailHtml(record, whatsappUrl) {
  const waSection = whatsappUrl
    ? `<div style="margin:24px 0;text-align:center;">
         <a href="${escHtml(whatsappUrl)}" style="display:inline-block;background:#C6FF33;color:#000000;border:2px solid #000000;padding:14px 24px;font-family:monospace;font-size:13px;font-weight:700;text-decoration:none;text-transform:uppercase;letter-spacing:0.06em;">
           Join Official Bootcamp WhatsApp Group &#10132;
         </a>
         <p style="margin:10px 0 0;font-size:12px;color:#b8b0cc;">Or copy invite link: <a href="${escHtml(whatsappUrl)}" style="color:#C6FF33;">${escHtml(whatsappUrl)}</a></p>
       </div>`
    : `<p style="margin:18px 0;font-size:13px;color:#d6ccf0;">Our WhatsApp Community invite link will also be shared directly on your WhatsApp number (<b>${escHtml(record.phone)}</b>) before Day 1.</p>`;

  return `<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#0a0910;font-family:Arial,Helvetica,sans-serif;color:#111111;">
  <div style="max-width:600px;margin:0 auto;background:#11101a;border:2px solid #C6FF33;color:#ffffff;padding:28px;">
    <div style="font-family:monospace;font-size:11px;letter-spacing:0.12em;color:#C6FF33;font-weight:700;text-transform:uppercase;margin-bottom:8px;">
      TEAM 012 ARGUS × NRL 2026 // CONFIRMED
    </div>
    <h1 style="margin:0 0 12px;font-size:26px;line-height:1.15;color:#ffffff;">
      Seat Confirmed for the Free Robotics Bootcamp!
    </h1>
    <p style="margin:0 0 18px;font-size:15px;line-height:1.55;color:#e6dff7;">
      Hi <b>${escHtml(record.name)}</b>, thank you for registering! Your spot in the <b>ARGUS Free 5-Day Online Robotics Bootcamp</b> is officially reserved at zero cost (&#8377;0).
    </p>

    <div style="background:#1a1629;border:1.5px solid #7D39EB;padding:16px;margin-bottom:20px;font-size:13.5px;line-height:1.7;color:#f3f0fc;">
      <div><b>Registration ID:</b> <span style="color:#C6FF33;font-family:monospace;">${escHtml(record.regId)}</span></div>
      <div><b>Dates:</b> 20 – 25 December 2026 (5-Day Online Program)</div>
      <div><b>Daily Timing:</b> 8:00 – 9:00 PM IST (up to 2 hours with live Q&amp;A)</div>
      <div><b>Track Selected:</b> ${escHtml(record.interest)} (${escHtml(record.level)})</div>
      <div><b>School / Grade:</b> ${escHtml(record.school)} (${escHtml(record.grade)})</div>
    </div>

    <div style="font-size:13.5px;line-height:1.6;color:#d9d2f2;">
      <b>5 Core Modules Covered:</b><br>
      1. Intro to Robotics &amp; Engineering Thinking<br>
      2. Programming, Telemetry &amp; Control<br>
      3. Mechanical Hardware &amp; Actuators<br>
      4. 3D CAD Design Workflow (Onshape)<br>
      5. Full Robot System Integration
    </div>

    ${waSection}

    <div style="border-top:1px solid #2f2a42;padding-top:14px;margin-top:20px;font-family:monospace;font-size:11px;color:#a59ec0;">
      TEAM 012 ARGUS · BUILT TO THINK. ENGINEERED TO COMPETE.<br>
      https://argusnrl.vercel.app
    </div>
  </div>
</body>
</html>`;
}

async function sendViaResend({ apiKey, from, to, replyTo, subject, html, text }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: Array.isArray(to) ? to : [to],
      reply_to: replyTo || undefined,
      subject,
      html: html || undefined,
      text: text || undefined,
    }),
  });
  return res.ok;
}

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

  const smtp = createTransporter();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const resendFrom = cleanStr(process.env.RESEND_FROM_EMAIL || "ARGUS Bootcamp <onboarding@resend.dev>", 160);
  const resendHasVerifiedDomain = Boolean(resendKey && !resendFrom.toLowerCase().includes("onboarding@resend.dev"));
  const adminEmail = cleanStr(process.env.ARGUS_ADMIN_EMAIL || (smtp ? smtp.user : "") || "alokmishra.one@gmail.com", 180);

  if (body.kind === "contact") {
    const name = cleanStr(body.name, 100);
    const email = cleanStr(body.email, 160);
    const enquiryType = cleanStr(body.enquiryType || "General", 60);
    const message = String(body.message || "").trim().slice(0, 2000);
    if (!name || !isValidEmail(email) || !message) {
      return res.status(400).json({ ok: false, error: "Please complete all required contact fields." });
    }
    let emailSent = false;
    if (resendKey && adminEmail) {
      try {
        emailSent = await sendViaResend({
          apiKey: resendKey,
          from: resendFrom,
          to: adminEmail,
          replyTo: email,
          subject: `[ARGUS Contact] ${enquiryType} from ${name}`,
          text: `Name: ${name}\nEmail: ${email}\nEnquiry Type: ${enquiryType}\n\nMessage:\n${message}`,
        });
      } catch (err) {
        console.warn("Resend contact notify failed:", err);
      }
    }
    if (!emailSent && smtp && adminEmail) {
      await smtp.transporter.sendMail({
        from: `"ARGUS Website Contact" <${smtp.user}>`,
        to: adminEmail,
        replyTo: email,
        subject: `[ARGUS Contact] ${enquiryType} from ${name}`,
        text: `Name: ${name}\nEmail: ${email}\nEnquiry Type: ${enquiryType}\n\nMessage:\n${message}`,
      });
      emailSent = true;
    }
    return res.status(200).json({ ok: true, emailSent });
  }

  const name = cleanStr(body.name, 100);
  const phone = cleanStr(body.phone, 30);
  const email = cleanStr(body.email, 160);
  const school = cleanStr(body.school, 140);
  const grade = cleanStr(body.grade || "Class 10", 40);
  const city = cleanStr(body.city || "Delhi", 80);
  const level = cleanStr(body.level || "Beginner", 40);
  const interest = cleanStr(body.interest || "All-round Robotics", 80);
  const goal = String(body.goal || "").trim().slice(0, 600);
  const regId = cleanStr(body.regId || `ARG-${Math.random().toString(36).slice(2, 6).toUpperCase()}`, 24);
  const whatsappUrl = (process.env.ARGUS_WHATSAPP_URL || "").trim();

  if (!name || !isValidEmail(email) || phone.replace(/\D/g, "").length < 10 || !school) {
    return res.status(400).json({ ok: false, error: "Please provide valid name, 10-digit WhatsApp number, email, and school." });
  }

  const record = {
    regId,
    name,
    phone,
    email,
    school,
    grade,
    city,
    level,
    interest,
    goal,
    bootcamp: "20-25 Dec 2026 (Free Virtual)",
    submittedAt: cleanStr(body.submittedAt || new Date().toISOString(), 40),
  };

  let savedFirebase = false;
  let emailSent = false;
  let adminNotified = false;

  try {
    savedFirebase = await saveBootcampToFirestore(record);
  } catch (err) {
    console.warn("Firestore REST error:", err);
  }

  const studentSubject = `Seat Confirmed (${regId}) — ARGUS Free Robotics Bootcamp (20–25 Dec)`;
  const studentHtml = buildStudentEmailHtml(record, whatsappUrl);
  const studentText =
    `Hi ${name},\n\n` +
    `Your seat for the ARGUS Free 5-Day Online Robotics Bootcamp (20–25 Dec 2026, 8:00–9:00 PM IST daily) is CONFIRMED.\n` +
    `Registration ID: ${regId}\n` +
    `School / Grade: ${school} (${grade})\n` +
    `Track: ${interest} (${level})\n` +
    (whatsappUrl ? `\nJoin Bootcamp WhatsApp Group: ${whatsappUrl}\n` : "") +
    `\nTeam 012 ARGUS — Built to think. Engineered to compete.`;

  const adminSubject = `[New Bootcamp Student] ${name} (${school}) — ${regId}`;
  const adminText =
    `New Bootcamp Registration\n\n` +
    `ID: ${regId}\nName: ${name}\nWhatsApp: ${phone}\nEmail: ${email}\n` +
    `School: ${school}\nGrade: ${grade}\nCity: ${city}\nLevel: ${level}\n` +
    `Track: ${interest}\nGoal: ${goal || "None"}`;

  if (resendKey) {
    try {
      if (adminEmail) {
        adminNotified = await sendViaResend({
          apiKey: resendKey,
          from: resendFrom,
          to: adminEmail,
          replyTo: email,
          subject: adminSubject,
          text: adminText,
        });
      }
      if (resendHasVerifiedDomain) {
        emailSent = await sendViaResend({
          apiKey: resendKey,
          from: resendFrom,
          to: email,
          replyTo: adminEmail,
          subject: studentSubject,
          html: studentHtml,
          text: studentText,
        });
      }
    } catch (err) {
      console.warn("Resend email failed:", err);
    }
  }

  if (smtp) {
    try {
      if (!emailSent) {
        await smtp.transporter.sendMail({
          from: `"Team ARGUS × NRL 2026" <${smtp.user}>`,
          to: email,
          replyTo: adminEmail || smtp.user,
          subject: studentSubject,
          html: studentHtml,
          text: studentText,
        });
        emailSent = true;
      }
      if (!adminNotified && adminEmail) {
        await smtp.transporter.sendMail({
          from: `"ARGUS Bootcamp Bot" <${smtp.user}>`,
          to: adminEmail,
          replyTo: email,
          subject: adminSubject,
          text: adminText,
        });
        adminNotified = true;
      }
    } catch (err) {
      console.warn("SMTP confirmation email failed:", err);
    }
  }

  return res.status(200).json({
    ok: true,
    regId,
    savedFirebase,
    emailSent,
    adminNotified,
    whatsappUrl,
  });
};
