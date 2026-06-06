// Account auth — signup, login, logout, session-based.
// Passwords hashed with bcryptjs (10 salt rounds). Sessions in express-session
// memory store (process-local; restart = re-login).

const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("./db");

const router = express.Router();
const EMAIL_RE = /^\S+@\S+\.\S+$/;
const MIN_PASS = 8;

router.post("/signup", express.json(), async (req, res) => {
  const email = (req.body.email || "").trim().toLowerCase();
  const password = (req.body.password || "").toString();
  const name = (req.body.name || "").trim() || null;
  const phone = (req.body.phone || "").trim() || null;

  if (!EMAIL_RE.test(email)) {
    return res.status(400).json({ ok: false, error: "A valid email is required." });
  }
  if (password.length < MIN_PASS) {
    return res.status(400).json({ ok: false, error: `Password must be at least ${MIN_PASS} characters.` });
  }
  if (db.getUserByEmail(email)) {
    return res.status(409).json({ ok: false, error: "An account with that email already exists. Sign in instead." });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  const user = db.createUser({ email, passwordHash, name, phone });
  req.session.userId = user.id;
  res.json({ ok: true, user });
});

router.post("/login", express.json(), async (req, res) => {
  const email = (req.body.email || "").trim().toLowerCase();
  const password = (req.body.password || "").toString();
  const row = db.getUserByEmail(email);
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    return res.status(401).json({ ok: false, error: "Email or password didn't match." });
  }
  req.session.userId = row.id;
  res.json({ ok: true, user: db.getUserById(row.id) });
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

router.get("/me", (req, res) => {
  if (!req.session.userId) return res.json({ ok: true, user: null });
  res.json({ ok: true, user: db.getUserById(req.session.userId) });
});

router.get("/me/wishes", (req, res) => {
  if (!req.session.userId) return res.status(401).json({ ok: false, error: "Not signed in." });
  const wishes = db.listUserWishes(req.session.userId, 100);
  res.json({ ok: true, count: wishes.length, wishes });
});

module.exports = router;
