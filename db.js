// SQLite persistence — replaces the original in-memory wish store and
// adds user accounts. Single file, no external service.
//
// Sessions still live in process memory (express-session default) — restarts
// log users out. Swap to a sqlite session store later if it matters.

const path = require("path");
const fs = require("fs");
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
    image_kind           TEXT,    -- 'photo' | 'sketch' | NULL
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
`);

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
  getWishById:     db.prepare(`SELECT * FROM wishes WHERE id = ?`),
  listUserWishes:  db.prepare(`SELECT * FROM wishes WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`),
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
function getWish(id)                 { return rowToWish(stmts.getWishById.get(id)); }
function listUserWishes(userId, limit = 50) {
  return stmts.listUserWishes.all(userId, limit).map(rowToWish);
}

module.exports = {
  db,
  createUser, getUserByEmail, getUserById,
  createWish, setWishMarket, setWishClarify, updateWishDescription,
  setWishStatus, getWish, listUserWishes,
};
