const {
  validateRegistrationInput,
  getClientIp,
  checkRateLimit,
  cleanStr,
} = require("./_lib/bootcamp-core");

let prismaSingleton = null;

function resolveDatabaseUrl() {
  const direct =
    process.env.DATABASE_URL ||
    process.env.PRISMA_DATABASE_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL ||
    "";
  if (direct.trim()) return direct.trim();
  for (const [k, v] of Object.entries(process.env || {})) {
    if (/(DATABASE_URL|PRISMA_DATABASE_URL|POSTGRES_URL)$/i.test(k) && typeof v === "string" && v.startsWith("postgres")) {
      return v.trim();
    }
  }
  return "";
}

function getPrismaClient() {
  if (typeof global.__ARGUS_PRISMA_OVERRIDE === "object" && global.__ARGUS_PRISMA_OVERRIDE) {
    return global.__ARGUS_PRISMA_OVERRIDE;
  }
  const dbUrl = resolveDatabaseUrl();
  if (!dbUrl) return null;
  if (!prismaSingleton) {
    const { PrismaClient } = require("@prisma/client");
    prismaSingleton = new PrismaClient({
      datasources: { db: { url: dbUrl } },
    });
  }
  return prismaSingleton;
}

module.exports = async (req, res) => {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(204).end();
  }

  if (req.method === "GET") {
    const prisma = getPrismaClient();
    if (!prisma) {
      return res.status(200).json({ ok: true, configured: false, reason: "DATABASE_URL not configured" });
    }
    try {
      const count = await prisma.bootcampRegistration.count();
      return res.status(200).json({ ok: true, configured: true, count });
    } catch (err) {
      return res.status(500).json({ ok: false, configured: true, error: cleanStr(err.message, 220) });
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

  if (String(body.company_website || "").trim()) {
    return res.status(200).json({ ok: true, duplicate: false });
  }

  const rl = checkRateLimit(`pg:${getClientIp(req)}`, 10);
  if (!rl.allowed) {
    return res.status(429).json({ ok: false, error: "Too many submissions. Please wait." });
  }

  const check = validateRegistrationInput(body);
  if (!check.ok) {
    return res.status(400).json({ ok: false, error: check.error, errors: check.errors });
  }

  const prisma = getPrismaClient();
  if (!prisma) {
    return res.status(200).json({
      ok: false,
      skipped: true,
      reason: "DATABASE_URL not configured",
    });
  }

  try {
    const email = check.data.email;
    const existing = await prisma.bootcampRegistration.findUnique({ where: { email } });
    const row = await prisma.bootcampRegistration.upsert({
      where: { email },
      update: {
        fullName: check.data.full_name,
        phone: check.data.phone,
        school: check.data.school,
        city: check.data.city,
        classYear: check.data.class_year,
      },
      create: {
        fullName: check.data.full_name,
        email,
        phone: check.data.phone,
        school: check.data.school,
        city: check.data.city,
        classYear: check.data.class_year,
        emailStatus: "queued",
        notes: "site form",
      },
    });
    return res.status(200).json({
      ok: true,
      id: row.id,
      duplicate: Boolean(existing),
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: cleanStr(err.message, 220),
    });
  }
};
