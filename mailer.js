// Mailer — the one place email actually leaves the building.
//
// Two modes, chosen at runtime by whether RESEND_API_KEY is set:
//   • live  → POST to the Resend HTTP API (no SDK; uses global fetch, Node 18+)
//   • log   → print the message to the console and return ok
//
// Everything upstream (email.js compose, verification codes) just calls
// send() and doesn't care which mode is active. Paste the key into .env and
// the same code goes live — no other change.

const FROM = process.env.EMAIL_FROM || "Genie in a Lamp <noreply@trythegenie.com>";
const REPLY_TO = process.env.EMAIL_REPLY_TO || "support@trythegenie.com";
const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const LIVE = !!RESEND_API_KEY;

// send({ to, subject, html, text }) → { ok, id?, error?, mode }
async function send({ to, subject, html, text }) {
  if (!to || !subject) {
    return { ok: false, error: "send() needs at least { to, subject }", mode: LIVE ? "live" : "log" };
  }

  if (!LIVE) {
    // Log mode — no key yet. Show enough to confirm the flow without spamming
    // the console with full HTML.
    console.log(
      `📧 [log-mode] would send → to=${to} from="${FROM}" subject="${subject}"` +
        (text ? `\n      ${text.split("\n").slice(0, 4).join("\n      ")}${text.split("\n").length > 4 ? "\n      …" : ""}` : "")
    );
    return { ok: true, id: "log-mode", mode: "log" };
  }

  try {
    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: FROM,
        to: Array.isArray(to) ? to : [to],
        reply_to: REPLY_TO,
        subject,
        html: html || undefined,
        text: text || undefined,
      }),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      console.error(`📧 Resend ${resp.status}: ${body?.message || JSON.stringify(body)}`);
      return { ok: false, error: body?.message || `HTTP ${resp.status}`, mode: "live" };
    }
    console.log(`📧 sent → ${to} (resend id ${body.id})`);
    return { ok: true, id: body.id, mode: "live" };
  } catch (e) {
    console.error("📧 Resend send crashed:", e.message);
    return { ok: false, error: e.message, mode: "live" };
  }
}

module.exports = { send, FROM, REPLY_TO, isLive: () => LIVE };
