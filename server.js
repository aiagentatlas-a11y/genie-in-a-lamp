// Genie in a Lamp — minimal Express skeleton.
// Serves the landing page and accepts wish submissions.
// Storage is in-memory + uploads on disk; swap for Postgres + S3 per the README roadmap.

require("dotenv").config();

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const express = require("express");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const multer = require("multer");
const { scrub } = require("./market");
const { getClarifyingQuestions, mergeAnswers } = require("./clarifier");
const { draftOffer, notifyOperator, sendTelegram } = require("./autopilot");
const usps = require("./usps");
const {
  compose: composeEmail,
  composeVerification,
  composeFound,
  composeReceipt,
  composeCancelled,
} = require("./email");
const mailer = require("./mailer");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const dbApi = require("./db");
const authRouter = require("./auth");

// --- email verification helpers ---
const CODE_TTL_MIN = 10;        // code lifetime
const CODE_MAX_ATTEMPTS = 5;    // wrong tries before a code is burned

// Issue a 6-digit code for an email, store its hash, and send it. Returns
// { ok } — never leaks the code back to the caller.
async function sendVerificationCode(email) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const codeHash = await bcrypt.hash(code, 10);
  const expiresAt = new Date(Date.now() + CODE_TTL_MIN * 60_000).toISOString();
  dbApi.issueEmailCode({ email, codeHash, expiresAt });
  const msg = composeVerification(code, { ttlMinutes: CODE_TTL_MIN });
  const r = await mailer.send({ to: email, subject: msg.subject, html: msg.html, text: msg.text });
  return { ok: r.ok, mode: r.mode };
}

// Send the wish confirmation for every not-yet-confirmed wish on an address,
// marking each sent. Called once an email verifies.
async function flushConfirmations(email) {
  const pending = dbApi.unconfirmedWishesForEmail(email);
  for (const wish of pending) {
    try {
      const msg = composeEmail(wish);
      const r = await mailer.send({ to: email, subject: msg.subject, html: msg.html, text: msg.text });
      if (r.ok) dbApi.markConfirmationSent(wish.id);
    } catch (e) {
      console.error(`confirmation send failed for wish #${wish.id}:`, e.message);
    }
  }
  return pending.length;
}

const app = express();
const PORT = process.env.PORT || 3000;

// Absolute base for links baked into emails (approve/cancel etc.). The running
// host can't know its own public URL, so it's configured.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "https://trythegenie.com").replace(/\/+$/, "");
// Admin key guards internal routes (marking a wish "found"). No key → disabled.
const ADMIN_KEY = process.env.ADMIN_KEY || "";

// Auto-pilot: when on, a finished scrub auto-drafts an offer and pings the
// operator on Telegram with one-tap send/reject links. Kill switch = AUTO_OFFER.
const AUTO_OFFER = (process.env.AUTO_OFFER || "off").toLowerCase() === "on";
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";

// Stripe (test mode until live keys are pasted). If STRIPE_SECRET_KEY is unset,
// `stripe` stays null and the approve flow falls back to record-now-charge-later
// so the live site keeps working until keys are added.
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "";
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";
const stripe = STRIPE_SECRET_KEY ? require("stripe")(STRIPE_SECRET_KEY) : null;

// --- small view/format helpers for the action pages + emails ---
function fmtUSD(n) {
  if (n == null || !Number.isFinite(+n)) return "—";
  return "$" + (+n).toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}
function actionUrl(wish, action) {
  return `${PUBLIC_BASE_URL}/wish/${wish.id}/${action}?token=${wish.actionToken}`;
}
// Constant-time token check. False on any missing piece or length mismatch.
function tokenOk(wish, token) {
  if (!wish || !wish.actionToken || !token) return false;
  const a = Buffer.from(String(wish.actionToken));
  const b = Buffer.from(String(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Same, for the operator's draft-stamp links (a separate per-wish token).
function operatorTokenOk(wish, token) {
  if (!wish || !wish.operatorToken || !token) return false;
  const a = Buffer.from(String(wish.operatorToken));
  const b = Buffer.from(String(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Auto-pilot: draft an offer from the scrub and ping the operator to stamp it.
// No-ops (with a log line) when disabled or when confidence is too low to price.
async function maybeAutoDraft(wish, market) {
  if (!AUTO_OFFER) return;
  const draft = draftOffer(wish, market);
  if (!draft || draft.skip) {
    console.log(`  auto-offer: skipped wish #${wish.id} — ${draft?.skip || "no draft"}`);
    return;
  }
  const drafted = dbApi.setWishDraft(wish.id, draft);   // status → 'hunting', mints operator token
  const base = `${PUBLIC_BASE_URL}/wish/${wish.id}`;
  const r = await notifyOperator({
    wish: drafted,
    draft,
    sendUrl: `${base}/send-offer?token=${drafted.operatorToken}`,
    rejectUrl: `${base}/reject-draft?token=${drafted.operatorToken}`,
    botToken: TELEGRAM_BOT_TOKEN,
    chatId: TELEGRAM_CHAT_ID,
  });
  console.log(`  auto-offer: wish #${wish.id} drafted @ $${draft.price}, operator ping ${r.ok ? "sent" : "FAILED (" + r.error + ")"}`);
}
// Branded standalone HTML page for the email-link landing screens.
function actionPage({ heading, body = "", cta = "" }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Genie in a Lamp</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;
       font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
       background:radial-gradient(circle at 50% -10%,#141a3a 0%,#090c1c 55%);color:#f6f6fb;}
  .card{width:min(100%,440px);background:#131732;border:1px solid rgba(212,175,55,0.3);
        border-radius:16px;padding:30px 26px;text-align:center;}
  .brand{color:#f0c75e;font-weight:700;font-size:20px;letter-spacing:0.4px;margin-bottom:18px;}
  h1{font-size:22px;margin:0 0 12px;}
  p{color:#cfd3e8;font-size:14px;line-height:1.6;margin:0 0 16px;}
  .muted{color:#9aa0c0;}
  .btn{display:inline-block;background:linear-gradient(90deg,#d4af37,#f0c75e);color:#1a1500;
       font-weight:700;text-decoration:none;padding:13px 26px;border-radius:12px;font-size:15px;
       border:none;cursor:pointer;}
  form{margin:0;}
</style></head><body>
  <div class="card">
    <div class="brand">🧞 Genie in a Lamp</div>
    <h1>${heading}</h1>
    ${body}
    ${cta}
  </div>
</body></html>`;
}

const UPLOADS_DIR = path.join(__dirname, "uploads");
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Sessions — keep a stable secret across restarts, write one to .env if absent.
const SESSION_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

// Behind exactly one reverse proxy (Caddy) when public. Trusting hop 1 lets
// express read the real client IP from X-Forwarded-For (for rate limiting) and
// the real scheme from X-Forwarded-Proto (for secure cookies). A specific
// number — not `true` — so the value can't be spoofed to bypass rate limits.
app.set("trust proxy", 1);

// Secure cookies only once we're behind HTTPS (set SECURE_COOKIES=true in .env
// when the Caddy/TLS front is live). Left false so plain-http tailnet access
// still keeps sessions working.
const SECURE_COOKIES = process.env.SECURE_COOKIES === "true";

app.use(cookieParser());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 14, // 14 days
    secure: SECURE_COOKIES,
  },
}));

// --- rate limiters (protect the email-sending + brute-forceable endpoints) ---
// JSON 429 so the front-end shows a clean message. Keyed by client IP.
const jsonTooMany = (msg) => (req, res) =>
  res.status(429).json({ ok: false, error: msg });

// Email-sending endpoints (each call can fire a real Resend message). Tight.
const emailLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 min
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonTooMany("Too many requests — please wait a few minutes and try again."),
});

// Code-checking endpoint — per-code attempts are already capped in the handler;
// this stops IP-level brute forcing across many codes.
const confirmLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: jsonTooMany("Too many attempts — please wait a few minutes."),
});

// One-line access log on every request so we can see browser activity.
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - start;
    console.log(`${new Date().toISOString().slice(11,19)} ${req.method} ${req.url} ${res.statusCode} ${ms}ms`);
  });
  next();
});

// TEMP debug: log what we received for /auth/login so we can see why Ryan's
// browser keeps getting rejected when the same creds work via curl.
app.use("/auth/login", (req, res, next) => {
  const orig = res.json.bind(res);
  res.json = (body) => {
    let bodyEmail = "(no body parse)";
    let bodyPwLen = "?";
    try {
      const b = req.body || {};
      bodyEmail = JSON.stringify(b.email || "");
      bodyPwLen = String((b.password || "").length);
    } catch {}
    console.log(`  ↳ login email=${bodyEmail} pw_len=${bodyPwLen} resp_ok=${body?.ok} err=${body?.error || ""}`);
    return orig(body);
  };
  next();
});

// Stripe webhook — registered BEFORE the JSON body parser because signature
// verification needs the raw request bytes. This is the source of truth for
// "paid": a wish only becomes 'purchased' when Stripe confirms the payment.
app.post("/stripe/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  if (!stripe || !STRIPE_WEBHOOK_SECRET) return res.status(503).send("stripe not configured");
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    console.error("stripe webhook signature failed:", e.message);
    return res.status(400).send(`Webhook Error: ${e.message}`);
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const wishId = parseInt(session.metadata?.wishId, 10);
    const wish = dbApi.getWish(wishId);
    if (wish && wish.status === "found") {
      await finalizePurchase(wish, { stripeSessionId: session.id, amountPaid: session.amount_total });
      console.log(`  wish #${wishId} PAID via Stripe (session ${session.id}) → purchased + receipt sent`);
      // Surface the order + shipping address so it can actually be fulfilled.
      try {
        const ship = session.collected_information?.shipping_details || session.shipping_details || null;
        const cust = session.customer_details || {};
        const name = ship?.name || cust.name || "(no name)";
        const a = ship?.address || cust.address || {};
        const addr = [a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(", "), a.country]
          .filter(Boolean).join("\n");

        // USPS deliverability check — flag bad addresses before you ship.
        const ver = await usps.verifyAddress({
          line1: a.line1, line2: a.line2, city: a.city, state: a.state, zip: a.postal_code,
        });
        let verLine;
        if (!ver.configured) verLine = "🔎 USPS check: not configured (set USPS keys)";
        else if (!ver.ok) verLine = `🔎 USPS check: error (${ver.error})`;
        else if (ver.deliverable) verLine = "✓ USPS: address confirmed deliverable";
        else verLine = `⚠️ USPS: NOT confirmed (DPV=${ver.dpv}) — verify before shipping`;

        const msg = [
          `📦 ORDER TO FULFILL — Wish #${wish.id}`,
          wish.title,
          `Paid $${((session.amount_total || 0) / 100).toFixed(2)} · ${wish.email} · ${cust.phone || "no phone"}`,
          ``,
          `Ship to:`,
          name,
          addr || "(no address on session)",
          ``,
          verLine,
        ].join("\n");
        const r = await sendTelegram(msg, { botToken: TELEGRAM_BOT_TOKEN, chatId: TELEGRAM_CHAT_ID });
        console.log(`  fulfillment ping ${r.ok ? "sent" : "FAILED (" + r.error + ")"}`);
      } catch (e) {
        console.error("fulfillment ping crashed:", e);
      }
    } else {
      console.log(`  stripe webhook: wish #${wishId} not in 'found' state (status=${wish?.status || "missing"}) — ignored`);
    }
  }
  res.json({ received: true });
});

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
// no-store on HTML so iterating the landing page never gets stuck behind a
// cached client. Other static assets (CSS, images) revalidate normally.
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
  },
}));
app.use("/uploads", express.static(UPLOADS_DIR));

app.use("/auth", authRouter);

// Plain-HTML, no-JavaScript fallback login. Bypasses the modal entirely.
// GET /signin renders a form. POST /signin authenticates and redirects.
app.get("/signin", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Sign in</title>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:radial-gradient(circle at 50% -10%, #141a3a, #090c1c 55%); color:#f6f6fb;
         font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif; padding:24px; }
  .card { width: min(96vw, 360px); padding: 28px 24px; border: 1px solid rgba(212,175,55,0.35);
          border-radius: 16px; background: #131732; text-align: center; }
  h1 { margin: 0 0 6px; font-size: 22px; color:#f0c75e; }
  .sub { font-size: 13px; color: #9aa0c0; margin-bottom: 18px; }
  label { display:block; text-align:left; font-size:12px; color:#9aa0c0; margin: 10px 0 4px; }
  input { width:100%; padding:12px 14px; font-size:15px; border-radius:10px;
          border:1px solid rgba(212,175,55,0.3); background:#0f1228; color:#f6f6fb; }
  button { width:100%; margin-top:18px; padding:13px; border:none; border-radius:10px;
           background:linear-gradient(90deg,#d4af37,#f0c75e); color:#1a1500; font-size:14px; font-weight:700; cursor:pointer; }
  .err { margin-top: 12px; color:#ff8585; font-size: 12px; }
  a { color:#f0c75e; }
</style></head>
<body>
  <form class="card" method="post" action="/signin">
    <h1>🧞 Sign in</h1>
    <div class="sub">No-JS fallback. Plain form, server-side auth.</div>
    <label for="email">Email</label>
    <input id="email" name="email" type="email" autocomplete="email" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Sign in</button>
    ${req.query.err ? `<div class="err">${String(req.query.err).replace(/[<>&"]/g, "")}</div>` : ""}
    <div class="sub" style="margin-top:14px"><a href="/">&larr; back to genie</a></div>
  </form>
</body></html>`);
});

app.post("/signin", express.urlencoded({ extended: false }), async (req, res) => {
  const bcrypt = require("bcryptjs");
  const email = (req.body.email || "").trim().toLowerCase();
  const password = (req.body.password || "").toString();
  const row = dbApi.getUserByEmail(email);
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    return res.redirect("/signin?err=Email+or+password+didn%27t+match");
  }
  req.session.userId = row.id;
  // Force session save before redirect so the cookie is definitely set
  req.session.save(() => res.redirect("/"));
});

// Multer: accept a single optional `photo` file, store in uploads/.
// Filename gets stamped post-validation so we don't leak wish IDs on the
// disk before we know the wish is valid.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 }, // 8 MB photo cap
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/i.test(file.mimetype)) cb(null, true);
    else cb(new Error("Only JPG, PNG, WEBP, or GIF images are allowed."));
  },
});

// POST /wish — accept a wish: { title, description, maxPrice, photo (file) }
app.post("/wish", emailLimiter, upload.single("photo"), async (req, res) => {
  const title = (req.body.title || "").toString().trim();
  const description = (req.body.description || "").toString().trim();
  const maxPrice = parseFloat(req.body.maxPrice);
  const email = (req.body.email || "").toString().trim();
  const phone = (req.body.phone || "").toString().trim();
  const textUpdatesOptIn =
    String(req.body.textUpdates || "").toLowerCase() === "true" ||
    req.body.textUpdates === "on" ||
    req.body.textUpdates === "1";

  if (!title) {
    return res.status(400).json({ ok: false, error: "Give your wish a title." });
  }
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ ok: false, error: "A valid email is required so the genie can reach you." });
  }
  if (!Number.isFinite(maxPrice) || maxPrice <= 0) {
    return res.status(400).json({ ok: false, error: "A valid max budget is required." });
  }

  // Build the wish via SQLite. Note: file is written AFTER row insert so we
  // know the wish id for the filename. We accept a brief race where the wish
  // row exists with an imagePath that hasn't been flushed yet — for a
  // single-process server this is fine.
  let wish = dbApi.createWish({
    userId: req.session.userId || null,
    title,
    description: description || null,
    maxPrice,
    serviceFee: +(maxPrice * 0.1).toFixed(2),
    imagePath: null,
    imageKind: null,
    email,
    phone: phone || null,
    textUpdatesOptIn: textUpdatesOptIn && !!phone,
  });

  let imagePath = null;
  let imageKind = null;
  if (req.file) {
    const ext = (req.file.mimetype.split("/")[1] || "png").toLowerCase().replace("jpeg", "jpg");
    const filename = `wish-${wish.id}-photo.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, filename), req.file.buffer);
    imagePath = `/uploads/${filename}`;
    imageKind = "photo";
  }
  if (imagePath) {
    // Update the row with the actual paths now that we know them
    dbApi.db.prepare(
      "UPDATE wishes SET image_path = ?, image_kind = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(imagePath, imageKind, wish.id);
    wish.imagePath = imagePath;
    wish.imageKind = imageKind;
  }

  console.log(
    `New wish #${wish.id}: "${wish.title}" @ $${wish.maxPrice}` +
      (imageKind ? ` [${imageKind}]` : "") +
      (description ? ` — ${description.slice(0, 60)}${description.length > 60 ? "…" : ""}` : "")
  );

  // Synchronous market scrub — give the customer a realistic expectation
  // right now. Capped at ~6s so a slow upstream doesn't stall the form.
  let market = { ok: false, error: "skipped" };
  try {
    market = await scrub({
      title,
      description,
      maxPrice,
      apiKey: process.env.BRAVE_API_KEY,
    });
    wish.market = market;
    dbApi.setWishMarket(wish.id, market);
    console.log(
      `  market scrub: ${market.ok ? `${market.results.length} hits, verdict=${market.verdict?.tone}` : `failed (${market.error})`}`
    );
  } catch (e) {
    console.error("market scrub crashed:", e);
  }

  // When the scrub came up empty (or with very few hits) ask the LLM for
  // tailored follow-ups so the customer can give us better signal and we
  // retry the hunt. Fires only when needed — saves an LLM call otherwise.
  let clarify = null;
  if (market.ok && (market.results || []).length < 3) {
    try {
      const c = await getClarifyingQuestions({
        title,
        description,
        baseUrl: process.env.LITELLM_BASE_URL,
        apiKey: process.env.LITELLM_API_KEY,
      });
      clarify = c;
      wish.clarify = c;
      dbApi.setWishClarify(wish.id, c);
      console.log(`  clarifier: ${c.questions.length} questions (source=${c.source})`);
    } catch (e) {
      console.error("clarifier crashed:", e);
    }
  }

  // Compose the confirmation email so the UI can preview what's being sent.
  let email_preview = null;
  try {
    email_preview = composeEmail(wish);
  } catch (e) {
    console.error("email compose crashed:", e);
  }

  // Verified-customer gate. If this email has already proven itself, send the
  // confirmation now. If not, send a verification code instead and tell the
  // client to collect it — the confirmation flushes once the code is entered.
  let needsVerification = false;
  try {
    if (dbApi.isEmailVerified(email)) {
      const msg = composeEmail(wish);
      const r = await mailer.send({ to: email, subject: msg.subject, html: msg.html, text: msg.text });
      if (r.ok) dbApi.markConfirmationSent(wish.id);
    } else {
      needsVerification = true;
      await sendVerificationCode(email);
      console.log(`  wish #${wish.id}: email unverified → verification code sent to ${email}`);
    }
  } catch (e) {
    console.error("verification/confirmation send crashed:", e);
  }

  // Auto-pilot: draft an offer and ping the operator for a one-tap stamp.
  // Independent of customer verification — it's the operator's queue.
  try { await maybeAutoDraft(wish, market); } catch (e) { console.error("auto-draft crashed:", e); }

  res.json({ ok: true, wish, market, clarify, email_preview, needsVerification });
});

// POST /wish/:id/refine — second pass: take the customer's clarifying
// answers, fold them into the wish description, re-run the market scrub.
app.post("/wish/:id/refine", express.json({ limit: "1mb" }), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const wish = dbApi.getWish(id);
  if (!wish) return res.status(404).json({ ok: false, error: "wish not found" });

  const answers = req.body?.answers || {};
  if (typeof answers !== "object" || Array.isArray(answers)) {
    return res.status(400).json({ ok: false, error: "answers must be an object" });
  }
  const refinedDescription = mergeAnswers(wish.description, answers);
  if (refinedDescription === wish.description) {
    return res.status(400).json({ ok: false, error: "no new context to refine on" });
  }
  dbApi.updateWishDescription(wish.id, refinedDescription);
  wish.description = refinedDescription;

  let market = { ok: false, error: "skipped" };
  try {
    market = await scrub({
      title: wish.title,
      description: wish.description,
      maxPrice: wish.maxPrice,
      apiKey: process.env.BRAVE_API_KEY,
    });
    wish.market = market;
    dbApi.setWishMarket(wish.id, market);
    console.log(
      `refine wish #${wish.id}: ${market.ok ? `${market.results.length} hits, verdict=${market.verdict?.tone}` : `failed (${market.error})`}`
    );
  } catch (e) {
    console.error("refine scrub crashed:", e);
  }

  // If STILL too thin, offer one more round of questions
  let clarify = null;
  if (market.ok && (market.results || []).length < 3) {
    try {
      clarify = await getClarifyingQuestions({
        title: wish.title,
        description: wish.description,
        baseUrl: process.env.LITELLM_BASE_URL,
        apiKey: process.env.LITELLM_API_KEY,
      });
      wish.clarify = clarify;
      dbApi.setWishClarify(wish.id, clarify);
    } catch (e) {
      console.error("clarifier crashed:", e);
    }
  }

  let email_preview = null;
  try { email_preview = composeEmail(wish); } catch {}

  res.json({ ok: true, wish, market, clarify, email_preview });
});

// POST /verify/request { email } — (re)send a verification code. Used by the
// "resend code" button and as a standalone verify-my-email entry point.
app.post("/verify/request", emailLimiter, express.json(), async (req, res) => {
  const email = (req.body?.email || "").toString().trim().toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ ok: false, error: "A valid email is required." });
  }
  if (dbApi.isEmailVerified(email)) {
    return res.json({ ok: true, alreadyVerified: true });
  }
  const r = await sendVerificationCode(email);
  // Don't surface send failures in a way that reveals address state; just report.
  return res.json({ ok: true, sent: r.ok });
});

// POST /verify/confirm { email, code } — check the code. On success the email
// becomes a verified customer and any held wish confirmations go out.
app.post("/verify/confirm", confirmLimiter, express.json(), async (req, res) => {
  const email = (req.body?.email || "").toString().trim().toLowerCase();
  const code = (req.body?.code || "").toString().trim();
  if (!email || !code) {
    return res.status(400).json({ ok: false, error: "Email and code are required." });
  }
  if (dbApi.isEmailVerified(email)) {
    return res.json({ ok: true, verified: true, alreadyVerified: true });
  }

  const row = dbApi.getActiveCode(email);
  if (!row) {
    return res.status(400).json({ ok: false, error: "No active code — request a new one." });
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    dbApi.consumeCode(row.id);
    return res.status(400).json({ ok: false, error: "Code expired — request a new one." });
  }
  if (row.attempts >= CODE_MAX_ATTEMPTS) {
    dbApi.consumeCode(row.id);
    return res.status(429).json({ ok: false, error: "Too many attempts — request a new code." });
  }

  const match = await bcrypt.compare(code, row.code_hash);
  if (!match) {
    dbApi.bumpCodeAttempts(row.id);
    const left = Math.max(0, CODE_MAX_ATTEMPTS - (row.attempts + 1));
    return res.status(400).json({ ok: false, error: `Incorrect code. ${left} attempt${left === 1 ? "" : "s"} left.` });
  }

  dbApi.consumeCode(row.id);
  dbApi.markEmailVerified(email);
  const flushed = await flushConfirmations(email);
  console.log(`  email verified: ${email} (sent ${flushed} held confirmation${flushed === 1 ? "" : "s"})`);
  return res.json({ ok: true, verified: true, confirmationsSent: flushed });
});

// ---------------------------------------------------------------------------
// Found → approve / cancel flow (record now, charge later).
//
//   • Admin marks a wish "found" with an offer (POST /wish/:id/found, ADMIN_KEY
//     guarded) → stores the offer + emails the customer the found template.
//   • Customer acts from the email via tokened links. GET renders a confirm
//     page (so email link-scanners can't auto-trigger the action); POST
//     performs it and sends the receipt / cancellation email.
//   • No charge is taken — approval just records intent. Stripe is the TODO.
// ---------------------------------------------------------------------------

// Admin: present an offer and email the customer.
app.post("/wish/:id/found", async (req, res) => {
  if (!ADMIN_KEY || (req.get("x-admin-key") !== ADMIN_KEY && req.query.key !== ADMIN_KEY)) {
    return res.status(403).json({ ok: false, error: "admin key required" });
  }
  const id = parseInt(req.params.id, 10);
  if (!dbApi.getWish(id)) return res.status(404).json({ ok: false, error: "wish not found" });

  const { price, source, condition, notes, expiresInHours } = req.body || {};
  if (price == null || !Number.isFinite(+price)) {
    return res.status(400).json({ ok: false, error: "price (number) is required" });
  }

  const wish = dbApi.setWishOffer(id, { price, source, condition, notes });
  try {
    const msg = composeFound({
      wish,
      offer: { ...wish.offer, expiresInHours: expiresInHours || 48 },
      approveUrl: actionUrl(wish, "approve"),
      cancelUrl: actionUrl(wish, "cancel"),
    });
    const r = await mailer.send({ to: wish.email, subject: msg.subject, html: msg.html, text: msg.text });
    console.log(`  wish #${wish.id} → found, offer ${fmtUSD(wish.offer.price)}, email ${r.ok ? "sent" : "FAILED"} (${r.mode})`);
    return res.json({ ok: true, sent: r.ok, mode: r.mode, status: wish.status });
  } catch (e) {
    console.error("found email crashed:", e);
    return res.status(500).json({ ok: false, error: e.message });
  }
});

// Operator (auto-pilot rubber-stamp): one-click "send it" from the Telegram
// ping. Promotes a 'hunting' draft to a real customer offer and emails them.
app.get("/wish/:id/send-offer", async (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!operatorTokenOk(wish, req.query.token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This operator link is invalid or has expired.</p>` }));
  }
  if (wish.status === "found" || wish.status === "purchased") {
    return res.send(actionPage({ heading: "Already sent",
      body: `<p>The offer for <strong>${escHtml(wish.title)}</strong> has already gone to the customer.</p>` }));
  }
  if (wish.status !== "hunting" || !wish.offer) {
    return res.send(actionPage({ heading: "No draft to send",
      body: `<p class="muted">There's no pending draft for this wish (status: ${escHtml(wish.status)}).</p>` }));
  }
  // Mint the customer offer (status → found, generates the action token) + email.
  const sent = dbApi.setWishOffer(wish.id, {
    price: wish.offer.price, source: wish.offer.source,
    condition: wish.offer.condition, notes: wish.offer.notes,
  });
  try {
    const msg = composeFound({
      wish: sent,
      offer: { ...sent.offer, expiresInHours: 48 },
      approveUrl: actionUrl(sent, "approve"),
      cancelUrl: actionUrl(sent, "cancel"),
    });
    const r = await mailer.send({ to: sent.email, subject: msg.subject, html: msg.html, text: msg.text });
    console.log(`  wish #${sent.id} OFFER SENT (operator stamp) → ${fmtUSD(sent.offer.price)}, email ${r.ok ? "sent" : "FAILED"} (${r.mode})`);
  } catch (e) {
    console.error("send-offer email crashed:", e);
    return res.status(500).send(actionPage({ heading: "Send failed",
      body: `<p class="muted">The offer couldn't be emailed. Try again or send it manually.</p>` }));
  }
  return res.send(actionPage({ heading: "Offer sent ✓",
    body: `<p>The customer has been emailed the offer for <strong>${escHtml(wish.title)}</strong> at ${fmtUSD(wish.offer.price)}.</p>` }));
});

// Operator: one-click "reject" — discard the draft, back to pending.
app.get("/wish/:id/reject-draft", (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!operatorTokenOk(wish, req.query.token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This operator link is invalid or has expired.</p>` }));
  }
  if (wish.status !== "hunting") {
    return res.send(actionPage({ heading: "Nothing to reject",
      body: `<p class="muted">This wish has no pending draft (status: ${escHtml(wish.status)}).</p>` }));
  }
  dbApi.clearWishDraft(wish.id);
  console.log(`  wish #${wish.id} draft REJECTED (operator) → back to pending`);
  return res.send(actionPage({ heading: "Draft rejected",
    body: `<p class="muted">The draft for <strong>${escHtml(wish.title)}</strong> was discarded. It's back to pending for manual handling.</p>` }));
});

// Customer: approve & purchase.
app.get("/wish/:id/approve", (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!tokenOk(wish, req.query.token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This approval link is invalid or has expired. Reply to your email and we'll sort it out.</p>` }));
  }
  if (wish.status === "purchased") {
    return res.send(actionPage({ heading: "Already approved",
      body: `<p>You've already approved <strong>${escHtml(wish.title)}</strong>. Your receipt is in your inbox.</p>` }));
  }
  if (wish.status === "cancelled") {
    return res.send(actionPage({ heading: "This wish was cancelled",
      body: `<p class="muted">${escHtml(wish.title)} was cancelled. Want it after all? Make a new wish.</p>`,
      cta: `<a class="btn" href="${PUBLIC_BASE_URL}/">Make a new wish</a>` }));
  }
  if (wish.status !== "found") {
    return res.send(actionPage({ heading: "Nothing to approve yet",
      body: `<p class="muted">The genie hasn't presented an offer for this wish yet.</p>` }));
  }
  const price = wish.offer?.price, fee = wish.serviceFee, total = (price || 0) + (fee || 0);
  res.send(actionPage({
    heading: "Confirm your purchase",
    body: `<p><strong>${escHtml(wish.title)}</strong><br>
           <span class="muted">Item ${fmtUSD(price)} + genie's fee ${fmtUSD(fee)}</span></p>
           <p style="font-size:20px;color:#f0c75e;font-weight:700;">Total ${fmtUSD(total)}</p>`,
    cta: `<form method="POST" action="/wish/${wish.id}/approve?token=${encodeURIComponent(req.query.token)}">
            <button class="btn" type="submit">Approve &amp; purchase</button>
          </form>
          <p class="muted" style="margin-top:14px;">Not ready? Just close this page.</p>`,
  }));
});

// Finalize a purchase: mark purchased + send the receipt. Called by the Stripe
// webhook on confirmed payment, and by the no-keys fallback below.
async function finalizePurchase(wish, { stripeSessionId = null, amountPaid = null } = {}) {
  dbApi.setWishStatus(wish.id, "purchased");
  if (stripeSessionId) {
    try { dbApi.setWishStripeSession(wish.id, stripeSessionId); }
    catch (e) { console.error("store stripe session failed:", e.message); }
  }
  const order = {
    ref: `GEN-${wish.id}-${String(wish.actionToken).slice(0, 4).toUpperCase()}`,
    itemPrice: wish.offer?.price,
    fee: wish.serviceFee,
    amount: amountPaid != null ? amountPaid / 100 : (wish.offer?.price || 0) + (wish.serviceFee || 0),
  };
  try {
    const msg = composeReceipt({ wish, order });
    await mailer.send({ to: wish.email, subject: msg.subject, html: msg.html, text: msg.text });
  } catch (e) { console.error("receipt send crashed:", e); }
}

app.post("/wish/:id/approve", async (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  const token = req.query.token || req.body?.token;
  if (!tokenOk(wish, token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This approval link is invalid.</p>` }));
  }
  if (wish.status !== "found") {
    return res.send(actionPage({ heading: "Already handled",
      body: `<p class="muted">This wish is already <strong>${escHtml(wish.status)}</strong>.</p>` }));
  }

  const itemPrice = wish.offer?.price || 0;
  const fee = wish.serviceFee || 0;
  const totalCents = Math.round((itemPrice + fee) * 100);

  // Stripe configured → take payment first; the webhook finalizes on success.
  if (stripe) {
    try {
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: totalCents,
            product_data: {
              name: `Genie wish #${wish.id}: ${wish.title}`,
              description: `Item ${fmtUSD(itemPrice)} + genie's fee ${fmtUSD(fee)}`,
            },
          },
        }],
        customer_email: wish.email,
        // Capture where to ship — without this an order can't be fulfilled.
        shipping_address_collection: { allowed_countries: ["US"] },
        phone_number_collection: { enabled: true },
        metadata: { wishId: String(wish.id) },
        success_url: `${PUBLIC_BASE_URL}/wish/${wish.id}/approved?token=${encodeURIComponent(token)}`,
        cancel_url: `${PUBLIC_BASE_URL}/wish/${wish.id}/approve?token=${encodeURIComponent(token)}`,
      });
      return res.redirect(303, session.url);
    } catch (e) {
      console.error("stripe checkout create failed:", e.message);
      return res.status(500).send(actionPage({ heading: "Payment couldn't start",
        body: `<p class="muted">Something went wrong starting checkout. Reply to your email and we'll sort it out.</p>` }));
    }
  }

  // No Stripe keys yet → record-now-charge-later fallback (keeps the site working).
  console.log(`  wish #${wish.id} APPROVED (Stripe not configured) → record-now, NO CHARGE TAKEN`);
  await finalizePurchase(wish);
  res.send(actionPage({
    heading: "Purchase confirmed 🎉",
    body: `<p>The genie is on it. Your receipt for <strong>${escHtml(wish.title)}</strong> is on its way to your inbox.</p>
           <p class="muted">We'll email tracking the moment it ships.</p>`,
  }));
});

// Stripe success redirect lands here. The webhook is the source of truth; this
// page just reassures the customer (payment may finalize a beat later).
app.get("/wish/:id/approved", (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!wish) return res.status(404).send(actionPage({ heading: "Not found", body: `<p class="muted">That wish doesn't exist.</p>` }));
  res.send(actionPage({
    heading: "Payment received 🎉",
    body: `<p>Thank you — your payment for <strong>${escHtml(wish.title)}</strong> is confirmed. The genie is on it; your receipt is on its way.</p>
           <p class="muted">We'll email tracking the moment it ships.</p>`,
  }));
});

// Customer: cancel.
app.get("/wish/:id/cancel", (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!tokenOk(wish, req.query.token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This cancellation link is invalid.</p>` }));
  }
  if (wish.status === "cancelled") {
    return res.send(actionPage({ heading: "Already cancelled",
      body: `<p class="muted">${escHtml(wish.title)} is already cancelled. Nothing was charged.</p>` }));
  }
  if (wish.status === "purchased") {
    return res.send(actionPage({ heading: "Already approved",
      body: `<p>You already approved this one. Reply to your email if you need to undo it.</p>` }));
  }
  res.send(actionPage({
    heading: "Cancel this wish?",
    body: `<p><strong>${escHtml(wish.title)}</strong></p>
           <p class="muted">Nothing has been charged. Cancelling stops the genie hunting this one.</p>`,
    cta: `<form method="POST" action="/wish/${wish.id}/cancel?token=${encodeURIComponent(req.query.token)}">
            <button class="btn" type="submit" style="background:transparent;border:1px solid rgba(255,100,100,0.5);color:#ffb3b3;">Cancel my wish</button>
          </form>
          <p class="muted" style="margin-top:14px;">Changed your mind? Just close this page.</p>`,
  }));
});

app.post("/wish/:id/cancel", async (req, res) => {
  const wish = dbApi.getWish(parseInt(req.params.id, 10));
  if (!tokenOk(wish, req.query.token || req.body?.token)) {
    return res.status(403).send(actionPage({ heading: "Link not valid",
      body: `<p class="muted">This cancellation link is invalid.</p>` }));
  }
  if (wish.status === "cancelled") {
    return res.send(actionPage({ heading: "Already cancelled", body: `<p class="muted">Nothing was charged.</p>` }));
  }
  if (wish.status === "purchased") {
    return res.send(actionPage({ heading: "Already approved",
      body: `<p>This wish was already approved — reply to your email to undo.</p>` }));
  }
  dbApi.setWishStatus(wish.id, "cancelled");
  console.log(`  wish #${wish.id} CANCELLED by customer`);
  try {
    const msg = composeCancelled({ wish, makeWishUrl: `${PUBLIC_BASE_URL}/` });
    await mailer.send({ to: wish.email, subject: msg.subject, html: msg.html, text: msg.text });
  } catch (e) { console.error("cancelled email crashed:", e); }
  res.send(actionPage({
    heading: "Wish cancelled",
    body: `<p>Done — the genie has stopped hunting <strong>${escHtml(wish.title)}</strong>. Nothing was charged.</p>`,
    cta: `<a class="btn" href="${PUBLIC_BASE_URL}/">Make a new wish</a>`,
  }));
});

// Multer / validation errors → JSON, not the default Express HTML page
app.use((err, _req, res, _next) => {
  if (err) return res.status(400).json({ ok: false, error: err.message || String(err) });
});

// GET /wishes — list submitted wishes (dev/debug; only when logged in OR no
// session, for now). Returns the caller's wishes if signed in, otherwise the
// last N wishes (dev convenience).
app.get("/wishes", (req, res) => {
  if (req.session.userId) {
    const wishes = dbApi.listUserWishes(req.session.userId, 100);
    res.json({ ok: true, count: wishes.length, wishes });
  } else {
    const wishes = dbApi.db.prepare(
      "SELECT * FROM wishes ORDER BY id DESC LIMIT 20"
    ).all().map((r) => ({ id: r.id, title: r.title, maxPrice: r.max_price, status: r.status, createdAt: r.created_at }));
    res.json({ ok: true, count: wishes.length, wishes });
  }
});

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`🧞 Genie in a Lamp listening on http://localhost:${PORT}`);
});
