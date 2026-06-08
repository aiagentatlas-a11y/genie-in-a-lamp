// SQLite persistence — replaces the original in-memory wish store and
// adds user accounts. Single file, no external service.
//
// Sessions still live in process memory (express-session default) — restarts
// log users out. Swap to a sqlite session store later if it matters.

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const DATA_DIR = path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, "genie.db");

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    name          TEXT,
    phone         TEXT,
    created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS wishes (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id              INTEGER REFERENCES users(id) ON DELETE SET NULL,
    title                TEXT    NOT NULL,
    description          TEXT,
    max_price            REAL    NOT NULL,
    service_fee          REAL    NOT NULL,
    image_path           TEXT,
    image_kind           TEXT,    -- 'photo' | NULL
    email                TEXT    NOT NULL,
    phone                TEXT,
    text_updates_opt_in  INTEGER NOT NULL DEFAULT 0,
    status               TEXT    NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending','hunting','found','purchased','closed','cancelled')),
    market_json          TEXT,    -- serialized market scrub
    clarify_json         TEXT,    -- serialized clarifier output
    created_at           TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_wishes_user_created
    ON wishes(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_wishes_status
    ON wishes(status);

  -- Email verification: short-lived codes, hashed at rest (never store the
  -- plaintext code). One purpose for now ('verify'); column kept for reuse.
  CREATE TABLE IF NOT EXISTS email_codes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    email       TEXT    NOT NULL,
    code_hash   TEXT    NOT NULL,
    purpose     TEXT    NOT NULL DEFAULT 'verify',
    expires_at  TEXT    NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    consumed_at TEXT,
    created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_email_codes_lookup
    ON email_codes(email, purpose, consumed_at);

  -- Once an address proves it can receive a code, it lands here. This is the
  -- "verified customer" gate the wish flow checks.
  CREATE TABLE IF NOT EXISTS verified_emails (
    email       TEXT PRIMARY KEY,
    verified_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

// Additive migration: confirmation_sent guards against double-sending the
// wish confirmation once an email finally verifies. ALTER has no IF NOT EXISTS
// for columns, so check pragma first.
const wishCols = db.prepare("PRAGMA table_info(wishes)").all().map((c) => c.name);
if (!wishCols.includes("confirmation_sent")) {
  db.exec("ALTER TABLE wishes ADD COLUMN confirmation_sent INTEGER NOT NULL DEFAULT 0");
}

// Additive: the found→approve/cancel flow. `action_token` authorizes the
// customer's tokened email links; offer_* hold what the genie found. All
// nullable — no CHECK-constraint rebuild needed.
for (const [col, type] of [
  ["action_token", "TEXT"],
  ["offer_price", "REAL"],
  ["offer_source", "TEXT"],
  ["offer_condition", "TEXT"],
  ["offer_notes", "TEXT"],
  ["offer_at", "TEXT"],
  ["stripe_session_id", "TEXT"],
  ["operator_token", "TEXT"],   // authorizes the operator's one-click stamp links
]) {
  if (!wishCols.includes(col)) db.exec(`ALTER TABLE wishes ADD COLUMN ${col} ${type}`);
}

// ---------- prepared statements ----------

const stmts = {
  createUser: db.prepare(`
    INSERT INTO users (email, password_hash, name, phone)
    VALUES (?, ?, ?, ?)
  `),
  getUserByEmail: db.prepare(`SELECT * FROM users WHERE email = ?`),
  getUserById:    db.prepare(`SELECT id, email, name, phone, created_at FROM users WHERE id = ?`),

  createWish: db.prepare(`
    INSERT INTO wishes
      (user_id, title, description, max_price, service_fee,
       image_path, image_kind, email, phone, text_updates_opt_in)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  setWishMarket:   db.prepare(`UPDATE wishes SET market_json   = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`),
  setWishClarify:  db.prepare(`UPDATE wishes SET clarify_json  = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`),
  updateDescription: db.prepare(`UPDATE wishes SET description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`),
  setStatus:       db.prepare(`UPDATE wishes SET status        = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`),
  setOffer: db.prepare(`
    UPDATE wishes
       SET offer_price = ?, offer_source = ?, offer_condition = ?, offer_notes = ?,
           offer_at = CURRENT_TIMESTAMP,
           action_token = COALESCE(action_token, ?),
           status = 'found',
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
  `),
  // Auto-pilot: stash a drafted offer awaiting the operator's stamp. Uses the
  // 'hunting' status to mean "draft ready" and holds an operator_token. No
  // action_token yet — that's minted only when the operator sends the offer.
  setDraft: db.prepare(`
    UPDATE wishes
       SET offer_price = ?, offer_source = ?, offer_condition = ?, offer_notes = ?,
           offer_at = CURRENT_TIMESTAMP,
           operator_token = ?,
           status = 'hunting',
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
  `),
  clearDraft: db.prepare(`
    UPDATE wishes
       SET offer_price = NULL, offer_source = NULL, offer_condition = NULL,
           offer_notes = NULL, offer_at = NULL, operator_token = NULL,
           status = 'pending',
           updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
  `),
  getWishById:     db.prepare(`SELECT * FROM wishes WHERE id = ?`),
  listUserWishes:  db.prepare(`SELECT * FROM wishes WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`),

  // --- email verification ---
  invalidateCodes: db.prepare(`
    UPDATE email_codes SET consumed_at = CURRENT_TIMESTAMP
    WHERE email = ? AND purpose = ? AND consumed_at IS NULL
  `),
  insertCode: db.prepare(`
    INSERT INTO email_codes (email, code_hash, purpose, expires_at)
    VALUES (?, ?, ?, ?)
  `),
  activeCode: db.prepare(`
    SELECT * FROM email_codes
    WHERE email = ? AND purpose = ? AND consumed_at IS NULL
    ORDER BY id DESC LIMIT 1
  `),
  bumpAttempts: db.prepare(`UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?`),
  consumeCode:  db.prepare(`UPDATE email_codes SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?`),
  markVerified: db.prepare(`
    INSERT INTO verified_emails (email) VALUES (?)
    ON CONFLICT(email) DO NOTHING
  `),
  isVerified:   db.prepare(`SELECT 1 FROM verified_emails WHERE email = ?`),
  unconfirmedWishesForEmail: db.prepare(`
    SELECT * FROM wishes WHERE email = ? AND confirmation_sent = 0
  `),
  markConfirmationSent: db.prepare(`UPDATE wishes SET confirmation_sent = 1 WHERE id = ?`),
};

function rowToWish(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    maxPrice: row.max_price,
    serviceFee: row.service_fee,
    imagePath: row.image_path,
    imageKind: row.image_kind,
    email: row.email,
    phone: row.phone,
    textUpdatesOptIn: !!row.text_updates_opt_in,
    status: row.status,
    actionToken: row.action_token || null,
    operatorToken: row.operator_token || null,
    offer: row.offer_price != null ? {
      price: row.offer_price,
      source: row.offer_source,
      condition: row.offer_condition,
      notes: row.offer_notes,
      at: row.offer_at,
    } : null,
    market: row.market_json ? safeParse(row.market_json) : null,
    clarify: row.clarify_json ? safeParse(row.clarify_json) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }

function createUser({ email, passwordHash, name, phone }) {
  const info = stmts.createUser.run(email, passwordHash, name || null, phone || null);
  return rowToUser(stmts.getUserById.get(info.lastInsertRowid));
}
function getUserByEmail(email) { return stmts.getUserByEmail.get(email); }
function getUserById(id)        { return rowToUser(stmts.getUserById.get(id)); }
function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    createdAt: row.created_at,
  };
}

function createWish(w) {
  const info = stmts.createWish.run(
    w.userId || null,
    w.title,
    w.description || null,
    w.maxPrice,
    w.serviceFee,
    w.imagePath || null,
    w.imageKind || null,
    w.email,
    w.phone || null,
    w.textUpdatesOptIn ? 1 : 0,
  );
  return rowToWish(stmts.getWishById.get(info.lastInsertRowid));
}
function setWishMarket(id, market)   { stmts.setWishMarket.run(market ? JSON.stringify(market) : null, id); }
function setWishClarify(id, clarify) { stmts.setWishClarify.run(clarify ? JSON.stringify(clarify) : null, id); }
function updateWishDescription(id, d) { stmts.updateDescription.run(d, id); }
function setWishStatus(id, status)   { stmts.setStatus.run(status, id); }
function setWishStripeSession(id, sid) {
  db.prepare("UPDATE wishes SET stripe_session_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(sid, id);
}
// Store the genie's offer, generate a one-time action token if absent, and
// move the wish to 'found'. Returns the updated wish (with actionToken).
function setWishOffer(id, offer = {}) {
  const token = crypto.randomBytes(16).toString("hex");
  stmts.setOffer.run(
    offer.price != null ? Number(offer.price) : null,
    offer.source || null,
    offer.condition || null,
    offer.notes || null,
    token,
    id,
  );
  return rowToWish(stmts.getWishById.get(id));
}
// Auto-pilot draft: store a proposed offer in 'hunting' state with a fresh
// operator token (for the one-click stamp links). Returns the updated wish.
function setWishDraft(id, draft = {}) {
  const token = crypto.randomBytes(16).toString("hex");
  stmts.setDraft.run(
    draft.price != null ? Number(draft.price) : null,
    draft.source || null,
    draft.condition || null,
    draft.notes || null,
    token,
    id,
  );
  return rowToWish(stmts.getWishById.get(id));
}
// Operator rejected the draft: wipe the proposed offer, back to 'pending'.
function clearWishDraft(id) {
  stmts.clearDraft.run(id);
  return rowToWish(stmts.getWishById.get(id));
}
function getWish(id)                 { return rowToWish(stmts.getWishById.get(id)); }
function listUserWishes(userId, limit = 50) {
  return stmts.listUserWishes.all(userId, limit).map(rowToWish);
}

// ---------- email verification ----------

// Issue a fresh code: invalidate any outstanding codes for this email+purpose
// (so only the newest works), then store the hash + expiry. Atomic.
const issueCodeTxn = db.transaction((email, codeHash, purpose, expiresAt) => {
  stmts.invalidateCodes.run(email, purpose);
  stmts.insertCode.run(email, codeHash, purpose, expiresAt);
});
function issueEmailCode({ email, codeHash, purpose = "verify", expiresAt }) {
  issueCodeTxn(email, codeHash, purpose, expiresAt);
}
function getActiveCode(email, purpose = "verify") {
  return stmts.activeCode.get(email, purpose);
}
function bumpCodeAttempts(id) { stmts.bumpAttempts.run(id); }
function consumeCode(id)      { stmts.consumeCode.run(id); }
function markEmailVerified(email) { stmts.markVerified.run(email); }
function isEmailVerified(email) { return !!stmts.isVerified.get(email); }
function unconfirmedWishesForEmail(email) {
  return stmts.unconfirmedWishesForEmail.all(email).map(rowToWish);
}
function markConfirmationSent(id) { stmts.markConfirmationSent.run(id); }

module.exports = {
  db,
  createUser, getUserByEmail, getUserById,
  createWish, setWishMarket, setWishClarify, updateWishDescription,
  setWishStatus, setWishOffer, setWishDraft, clearWishDraft, setWishStripeSession, getWish, listUserWishes,
  issueEmailCode, getActiveCode, bumpCodeAttempts, consumeCode,
  markEmailVerified, isEmailVerified,
  unconfirmedWishesForEmail, markConfirmationSent,
};
