// Email composer — builds the confirmation message the customer gets
// after they submit a wish. Returns { subject, html, text } so the same
// content renders in a UI preview now and goes out via real SMTP later.

function fmtUSD(n) {
  if (n == null || !Number.isFinite(+n)) return "—";
  return "$" + (+n).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function priceLine(verdict) {
  if (!verdict) return "";
  if (verdict.low != null && verdict.high != null) {
    const med = verdict.median != null ? `, typically around ${fmtUSD(verdict.median)}` : "";
    return `Comparable listings ran ${fmtUSD(verdict.low)} – ${fmtUSD(verdict.high)}${med}.`;
  }
  return "";
}

function compose(wish) {
  const v = wish?.market?.verdict || null;
  const verdict =
    v?.headline ||
    "We didn't find public comps yet — we'll hunt private channels and update you within 24 hours.";

  const subject = `Your genie is hunting: ${wish.title}`;

  const lines = [];
  lines.push(`Wish #${wish.id} — your genie is on it.`);
  lines.push("");
  lines.push("The wish:");
  lines.push(`  ${wish.title}`);
  if (wish.description) lines.push(`  ${wish.description}`);
  lines.push("");
  lines.push("Your budget:");
  lines.push(`  Up to ${fmtUSD(wish.maxPrice)}`);
  lines.push("");
  lines.push("Realistic expectations:");
  lines.push(`  ${verdict}`);
  const pl = priceLine(v);
  if (pl) lines.push(`  ${pl}`);
  lines.push("");
  lines.push("What happens next:");
  lines.push("  • The genie hunts public and private channels.");
  lines.push("  • You'll hear from us as soon as something's worth showing.");
  lines.push(`  • Service fee on a successful find: ${fmtUSD(wish.serviceFee)} (10% of your budget).`);
  if (wish.textUpdatesOptIn && wish.phone) {
    lines.push("");
    lines.push(`Text alerts ON for ${wish.phone} — we'll ping you the moment we find something.`);
  }
  lines.push("");
  lines.push("Reply to this email anytime to add details or change course.");
  lines.push("");
  lines.push("— The Genie");
  const text = lines.join("\n");

  // HTML version — matches the same midnight/gold palette as the site
  const html = `
<!DOCTYPE html>
<html><body style="margin:0;background:#090c1c;color:#f6f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:28px 24px;">
    <div style="text-align:center;font-size:22px;font-weight:700;letter-spacing:0.5px;color:#f0c75e;margin-bottom:8px;">
      🧞 Genie in a Lamp
    </div>
    <div style="text-align:center;font-size:13px;color:#9aa0c0;font-style:italic;margin-bottom:24px;">
      Wish #${esc(wish.id)} — the genie is on it.
    </div>

    <div style="background:#131732;border:1px solid rgba(212,175,55,0.25);border-radius:12px;padding:18px 20px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:#9aa0c0;margin-bottom:6px;">The wish</div>
      <div style="font-size:16px;font-weight:600;color:#f6f6fb;">${esc(wish.title)}</div>
      ${wish.description ? `<div style="font-size:13px;color:#cfd3e8;margin-top:6px;">${esc(wish.description)}</div>` : ""}
      <div style="margin-top:12px;font-size:13px;color:#9aa0c0;">
        Your budget: <span style="color:#f0c75e;font-weight:600;">${fmtUSD(wish.maxPrice)}</span>
      </div>
    </div>

    <div style="background:#131732;border:1px solid rgba(212,175,55,0.25);border-radius:12px;padding:18px 20px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:#9aa0c0;margin-bottom:6px;">Realistic expectations</div>
      <div style="font-size:14px;color:#f6f6fb;line-height:1.5;">${esc(verdict)}</div>
      ${pl ? `<div style="font-size:12px;color:#9aa0c0;margin-top:6px;">${esc(pl)}</div>` : ""}
    </div>

    <div style="background:#131732;border:1px solid rgba(212,175,55,0.25);border-radius:12px;padding:18px 20px;margin-bottom:16px;">
      <div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:#9aa0c0;margin-bottom:8px;">What happens next</div>
      <ul style="margin:0;padding-left:18px;color:#cfd3e8;font-size:13px;line-height:1.6;">
        <li>The genie hunts public <em>and</em> private channels.</li>
        <li>You'll hear from us as soon as something's worth showing.</li>
        <li>Service fee on a successful find: <strong style="color:#f0c75e;">${fmtUSD(wish.serviceFee)}</strong> (10% of your budget).</li>
      </ul>
      ${
        wish.textUpdatesOptIn && wish.phone
          ? `<div style="margin-top:12px;padding:10px 12px;border:1px solid rgba(212,175,55,0.35);border-radius:8px;font-size:12px;color:#f0c75e;">📱 Text alerts ON for ${esc(wish.phone)} — we'll ping you the moment we find something.</div>`
          : ""
      }
    </div>

    <div style="text-align:center;font-size:12px;color:#9aa0c0;line-height:1.5;">
      Reply to this email anytime to add details or change course.<br>
      — The Genie
    </div>
  </div>
</body></html>`;

  return { subject, text, html };
}

// Verification-code email — sent before we trust an address. Short, no links
// to click (codes only), and the code is the visual centerpiece.
function composeVerification(code, { ttlMinutes = 10 } = {}) {
  const subject = `${code} is your Genie verification code`;

  const text = [
    "Confirm your email for Genie in a Lamp.",
    "",
    `Your verification code is: ${code}`,
    "",
    `It expires in ${ttlMinutes} minutes. Enter it on the page where you made your wish.`,
    "",
    "Didn't request this? You can safely ignore this email — no one can act on your wish until the code is entered.",
    "",
    "— The Genie",
  ].join("\n");

  const html = `
<!DOCTYPE html>
<html><body style="margin:0;background:#090c1c;color:#f6f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:28px 24px;">
    <div style="text-align:center;font-size:22px;font-weight:700;letter-spacing:0.5px;color:#f0c75e;margin-bottom:8px;">
      🧞 Genie in a Lamp
    </div>
    <div style="text-align:center;font-size:13px;color:#9aa0c0;margin-bottom:24px;">
      Confirm your email to unlock your wish.
    </div>
    <div style="background:#131732;border:1px solid rgba(212,175,55,0.25);border-radius:12px;padding:24px 20px;margin-bottom:16px;text-align:center;">
      <div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:#9aa0c0;margin-bottom:10px;">Your verification code</div>
      <div style="font-size:34px;font-weight:700;letter-spacing:8px;color:#f0c75e;font-family:'SF Mono',Menlo,Consolas,monospace;">${esc(code)}</div>
      <div style="font-size:12px;color:#9aa0c0;margin-top:12px;">Expires in ${esc(ttlMinutes)} minutes.</div>
    </div>
    <div style="text-align:center;font-size:12px;color:#9aa0c0;line-height:1.5;">
      Didn't request this? Ignore it — nothing happens to your wish until the code is entered.<br>
      — The Genie
    </div>
  </div>
</body></html>`;

  return { subject, text, html };
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

module.exports = { compose, composeVerification };
