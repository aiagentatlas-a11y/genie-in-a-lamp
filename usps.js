// USPS Addresses API (v3) — free US-only address *deliverability* check.
// OAuth2 client-credentials; token cached until ~1 min before expiry.
//
// No-ops cleanly when USPS_CLIENT_ID/SECRET are absent (returns
// { configured:false }) so the app keeps working until the key is added.
// Sign up: https://developer.usps.com  →  set USPS_CLIENT_ID / USPS_CLIENT_SECRET.

const BASE = (process.env.USPS_API_BASE || "https://apis.usps.com").replace(/\/+$/, "");
const CLIENT_ID = process.env.USPS_CLIENT_ID || "";
const CLIENT_SECRET = process.env.USPS_CLIENT_SECRET || "";

let _token = null;
let _exp = 0;

async function fetchJson(url, opts, timeoutMs) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...opts, signal: c.signal });
    const body = await resp.json().catch(() => ({}));
    return { ok: resp.ok, status: resp.status, body };
  } finally {
    clearTimeout(t);
  }
}

async function getToken(timeoutMs) {
  if (_token && Date.now() < _exp - 60000) return _token;
  const r = await fetchJson(`${BASE}/oauth2/v3/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      grant_type: "client_credentials",
    }),
  }, timeoutMs);
  if (!r.ok || !r.body?.access_token) {
    throw new Error(`oauth ${r.status}: ${JSON.stringify(r.body).slice(0, 140)}`);
  }
  _token = r.body.access_token;
  _exp = Date.now() + (r.body.expires_in || 3600) * 1000;
  return _token;
}

// Verify a US address. Returns one of:
//   { configured:false }                              — no USPS key set
//   { configured:true, ok:false, error }              — call failed
//   { configured:true, ok:true, deliverable, dpv, standardized }
// deliverable === true only when USPS DPV confirms the exact address.
async function verifyAddress({ line1, line2, city, state, zip } = {}, { timeoutMs = 7000 } = {}) {
  if (!CLIENT_ID || !CLIENT_SECRET) return { configured: false };
  if (!line1 || (!state && !zip)) return { configured: true, ok: false, error: "incomplete address" };
  try {
    const token = await getToken(timeoutMs);
    const qs = new URLSearchParams({
      streetAddress: line1,
      ...(line2 ? { secondaryAddress: line2 } : {}),
      ...(city ? { city } : {}),
      ...(state ? { state } : {}),
      ...(zip ? { ZIPCode: String(zip).slice(0, 5) } : {}),
    });
    const r = await fetchJson(`${BASE}/addresses/v3/address?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    }, timeoutMs);
    if (!r.ok) return { configured: true, ok: false, error: `http ${r.status}` };
    const dpv = r.body?.additionalInfo?.DPVConfirmation; // "Y" = deliverable
    const a = r.body?.address || {};
    const standardized = [
      a.streetAddress,
      a.secondaryAddress,
      [a.city, a.state, a.ZIPCode].filter(Boolean).join(", "),
    ].filter(Boolean).join("\n");
    return { configured: true, ok: true, deliverable: dpv === "Y", dpv: dpv || "?", standardized };
  } catch (e) {
    return { configured: true, ok: false, error: e.message };
  }
}

module.exports = { verifyAddress };
