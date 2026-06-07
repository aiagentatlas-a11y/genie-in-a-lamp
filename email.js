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

// ---------------------------------------------------------------------------
// Shared building blocks (used by the lifecycle emails below). The two original
// composers above keep their hand-rolled HTML; everything new shares these so
// the palette and structure stay consistent.
// ---------------------------------------------------------------------------

const C = {
  bg: "#090c1c", text: "#f6f6fb", gold: "#f0c75e", card: "#131732",
  border: "rgba(212,175,55,0.25)", muted: "#9aa0c0", body: "#cfd3e8", dim: "#6b7099",
};

// Full HTML document with the Genie header. `preheader` is the hidden snippet
// inbox clients show next to the subject line.
function shell({ tagline = "", preheader = "", inner = "", footer = "" }) {
  return `<!DOCTYPE html>
<html><body style="margin:0;background:${C.bg};color:${C.text};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  ${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>` : ""}
  <div style="max-width:520px;margin:0 auto;padding:28px 24px;">
    <div style="text-align:center;font-size:22px;font-weight:700;letter-spacing:0.5px;color:${C.gold};margin-bottom:8px;">🧞 Genie in a Lamp</div>
    ${tagline ? `<div style="text-align:center;font-size:13px;color:${C.muted};font-style:italic;margin-bottom:24px;">${esc(tagline)}</div>` : `<div style="height:8px;"></div>`}
    ${inner}
    ${footer}
  </div>
</body></html>`;
}

function card(label, inner) {
  return `<div style="background:${C.card};border:1px solid ${C.border};border-radius:12px;padding:18px 20px;margin-bottom:16px;">
    ${label ? `<div style="font-size:11px;letter-spacing:0.5px;text-transform:uppercase;color:${C.muted};margin-bottom:8px;">${esc(label)}</div>` : ""}
    ${inner}
  </div>`;
}

function button(label, url, { primary = true } = {}) {
  const style = primary
    ? `background:${C.gold};color:#090c1c;font-weight:700;`
    : `background:transparent;color:${C.muted};border:1px solid ${C.border};font-weight:600;`;
  return `<a href="${esc(url)}" style="display:inline-block;${style}text-decoration:none;padding:12px 22px;border-radius:10px;font-size:14px;margin:4px;">${esc(label)}</a>`;
}

// Transactional sign-off — no unsubscribe (these are about the customer's wish).
function signoff() {
  return `<div style="text-align:center;font-size:12px;color:${C.muted};line-height:1.5;margin-top:8px;">
    Reply anytime — a real person reads support@trythegenie.com.<br>— The Genie
  </div>`;
}

// Marketing footer — CAN-SPAM requires unsubscribe + a physical mailing address.
function marketingFooter({ unsubscribeUrl = "#", preferencesUrl = "" } = {}) {
  const addr = process.env.EMAIL_MAILING_ADDRESS ||
    "[set EMAIL_MAILING_ADDRESS in .env — a physical mailing address is legally required]";
  return `<div style="text-align:center;font-size:11px;color:${C.muted};line-height:1.7;margin-top:24px;border-top:1px solid ${C.border};padding-top:16px;">
    You're receiving this because you created an account at trythegenie.com.<br>
    ${preferencesUrl ? `<a href="${esc(preferencesUrl)}" style="color:${C.muted};">Manage preferences</a> &nbsp;·&nbsp; ` : ""}<a href="${esc(unsubscribeUrl)}" style="color:${C.muted};">Unsubscribe</a><br>
    <span style="color:${C.dim};">${esc(addr)}</span>
  </div>`;
}

// 3. WELCOME — marketing. Sent once on signup. Explains the model, names what
//    they'll hear about, links to preferences + unsubscribe.
function composeWelcome({ name, makeWishUrl = "#", preferencesUrl = "", unsubscribeUrl = "#" } = {}) {
  const hi = name ? `Welcome, ${name}.` : "Welcome.";
  const subject = "Your genie is ready 🧞";

  const text = [
    hi, "",
    "Tell the genie what you want and the most you'll pay. We hunt public listings and private channels, then bring you a real offer. If you buy, our fee is 10% of your budget — charged only on a successful find. No find, no fee.",
    "", "How it works:",
    "  1. Make a wish — name the item and your max price.",
    "  2. The genie hunts and reports back with a real offer.",
    "  3. You approve and purchase, or cancel. Always your call.",
    "", "What you'll hear from us:",
    "  • Wish updates — confirmations, offers, receipts. Always on; they're about your wishes.",
    "  • Text alerts — optional SMS the moment we find something. Toggle per wish.",
    "  • The Genie's Picks — occasional deals we think you'll like. Opt in or out anytime.",
    "",
    preferencesUrl ? `Manage what you hear about: ${preferencesUrl}` : "",
    makeWishUrl ? `Make your first wish: ${makeWishUrl}` : "",
    "", "— The Genie",
  ].filter((l) => l !== "" || true).join("\n");

  const inner =
    card("", `<div style="font-size:16px;font-weight:600;color:${C.text};margin-bottom:8px;">${esc(hi)}</div>
      <div style="font-size:14px;color:${C.body};line-height:1.6;">Tell the genie what you want and the most you'll pay. We hunt public listings <em>and</em> private channels, then bring you a real offer. Our fee is <strong style="color:${C.gold};">10% of your budget</strong> — charged only on a successful find. <strong>No find, no fee.</strong></div>`) +
    card("How it works", `<ol style="margin:0;padding-left:18px;color:${C.body};font-size:13px;line-height:1.7;">
        <li>Make a wish — name the item and your max price.</li>
        <li>The genie hunts and reports back with a real offer.</li>
        <li>You approve and purchase, or cancel. Always your call.</li>
      </ol>`) +
    card("What you'll hear from us", `<ul style="margin:0;padding-left:18px;color:${C.body};font-size:13px;line-height:1.7;">
        <li><strong style="color:${C.text};">Wish updates</strong> — confirmations, offers, receipts. Always on.</li>
        <li><strong style="color:${C.text};">Text alerts</strong> — optional SMS when we find something. Toggle per wish.</li>
        <li><strong style="color:${C.text};">The Genie's Picks</strong> — occasional deals. Opt in or out anytime.</li>
      </ul>`) +
    `<div style="text-align:center;margin:8px 0 4px;">${button("Make your first wish", makeWishUrl)}</div>`;

  const html = shell({
    tagline: "Three wishes not included. Unlimited ones are.",
    preheader: "Tell the genie what you want and the most you'll pay.",
    inner,
    footer: marketingFooter({ unsubscribeUrl, preferencesUrl }),
  });

  return { subject, text, html };
}

// 4. PRODUCT FOUND — transactional. The genie has a real offer; customer either
//    approves (purchase) or cancels. `offer` = { price, source, condition, url?,
//    notes?, expiresInHours? }.
function composeFound({ wish, offer = {}, approveUrl = "#", cancelUrl = "#" }) {
  const price = +offer.price;
  const fee = +wish.serviceFee;
  const total = (Number.isFinite(price) ? price : 0) + (Number.isFinite(fee) ? fee : 0);
  const expiry = offer.expiresInHours || 48;
  const subject = `Found it — ${wish.title}`;

  const text = [
    `Good news. The genie found it.`, "",
    `The wish: ${wish.title} (Wish #${wish.id})`,
    offer.source ? `Source: ${offer.source}` : "",
    offer.condition ? `Condition: ${offer.condition}` : "",
    offer.notes ? `Notes: ${offer.notes}` : "",
    "", "The numbers:",
    `  Item price:   ${fmtUSD(price)}`,
    `  Genie's fee:  ${fmtUSD(fee)} (10% of your budget)`,
    `  Total due:    ${fmtUSD(total)}`,
    "",
    `This offer is held for ${expiry} hours.`,
    "",
    `Approve & purchase: ${approveUrl}`,
    `Changed your mind? Cancel this wish: ${cancelUrl}`,
    "", "— The Genie",
  ].join("\n");

  const inner =
    card("The find", `<div style="font-size:16px;font-weight:600;color:${C.text};">${esc(wish.title)}</div>
      ${offer.source ? `<div style="font-size:13px;color:${C.muted};margin-top:6px;">Source: ${esc(offer.source)}</div>` : ""}
      ${offer.condition ? `<div style="font-size:13px;color:${C.muted};">Condition: ${esc(offer.condition)}</div>` : ""}
      ${offer.notes ? `<div style="font-size:13px;color:${C.body};margin-top:8px;line-height:1.5;">${esc(offer.notes)}</div>` : ""}`) +
    card("The numbers", `<table style="width:100%;border-collapse:collapse;font-size:14px;color:${C.body};">
        <tr><td style="padding:3px 0;">Item price</td><td style="text-align:right;">${fmtUSD(price)}</td></tr>
        <tr><td style="padding:3px 0;">Genie's fee <span style="color:${C.muted};font-size:12px;">(10% of budget)</span></td><td style="text-align:right;">${fmtUSD(fee)}</td></tr>
        <tr><td style="padding:8px 0 0;border-top:1px solid ${C.border};font-weight:700;color:${C.text};">Total due</td><td style="text-align:right;padding-top:8px;border-top:1px solid ${C.border};font-weight:700;color:${C.gold};">${fmtUSD(total)}</td></tr>
      </table>`) +
    `<div style="text-align:center;margin:8px 0;">
      ${button("Approve & purchase", approveUrl)}
      ${button("Cancel my wish", cancelUrl, { primary: false })}
    </div>
    <div style="text-align:center;font-size:12px;color:${C.muted};margin-bottom:8px;">This offer is held for ${esc(expiry)} hours.</div>`;

  const html = shell({
    tagline: "The genie found it.",
    preheader: `Found "${wish.title}" — ${fmtUSD(total)} all in. Approve or cancel.`,
    inner,
    footer: signoff(),
  });

  return { subject, text, html };
}

// 5. PURCHASE RECEIPT — transactional. Sent after the customer approves & pays.
//    `order` = { ref, amount, fee, itemPrice, paidAt? }.
function composeReceipt({ wish, order = {} }) {
  const subject = `Receipt — ${wish.title} (Wish #${wish.id})`;
  const text = [
    `Purchase confirmed. The genie is on it.`, "",
    `Wish #${wish.id}: ${wish.title}`,
    order.ref ? `Order ref: ${order.ref}` : "",
    "",
    `  Item price:   ${fmtUSD(order.itemPrice)}`,
    `  Genie's fee:  ${fmtUSD(order.fee)}`,
    `  Charged:      ${fmtUSD(order.amount)}`,
    "", "What happens next:",
    "  • The genie acquires your item and arranges delivery.",
    "  • We'll email you tracking the moment it ships.",
    "", "Questions? Just reply.", "", "— The Genie",
  ].join("\n");

  const inner =
    card("Confirmed", `<div style="font-size:16px;font-weight:600;color:${C.text};">${esc(wish.title)}</div>
      <div style="font-size:13px;color:${C.muted};margin-top:6px;">Wish #${esc(wish.id)}${order.ref ? ` · Order ${esc(order.ref)}` : ""}</div>`) +
    card("What you paid", `<table style="width:100%;border-collapse:collapse;font-size:14px;color:${C.body};">
        <tr><td style="padding:3px 0;">Item price</td><td style="text-align:right;">${fmtUSD(order.itemPrice)}</td></tr>
        <tr><td style="padding:3px 0;">Genie's fee</td><td style="text-align:right;">${fmtUSD(order.fee)}</td></tr>
        <tr><td style="padding:8px 0 0;border-top:1px solid ${C.border};font-weight:700;color:${C.text};">Charged</td><td style="text-align:right;padding-top:8px;border-top:1px solid ${C.border};font-weight:700;color:${C.gold};">${fmtUSD(order.amount)}</td></tr>
      </table>`) +
    card("What happens next", `<ul style="margin:0;padding-left:18px;color:${C.body};font-size:13px;line-height:1.7;">
        <li>The genie acquires your item and arranges delivery.</li>
        <li>We'll email tracking the moment it ships.</li>
      </ul>`);

  const html = shell({
    tagline: "Purchase confirmed.",
    preheader: `Receipt for "${wish.title}" — ${fmtUSD(order.amount)} charged.`,
    inner,
    footer: signoff(),
  });

  return { subject, text, html };
}

// 6. WISH CANCELLED — transactional. Confirms a cancellation; reassures no charge.
function composeCancelled({ wish, makeWishUrl = "#" }) {
  const subject = `Cancelled — ${wish.title} (Wish #${wish.id})`;
  const text = [
    `Done — your wish is cancelled.`, "",
    `Wish #${wish.id}: ${wish.title}`,
    "",
    "Nothing was charged. The genie has stopped hunting this one.",
    "",
    "Change your mind, or want something else? Make a new wish anytime:",
    makeWishUrl,
    "", "— The Genie",
  ].join("\n");

  const inner =
    card("Cancelled", `<div style="font-size:16px;font-weight:600;color:${C.text};">${esc(wish.title)}</div>
      <div style="font-size:13px;color:${C.muted};margin-top:6px;">Wish #${esc(wish.id)}</div>
      <div style="font-size:14px;color:${C.body};margin-top:12px;line-height:1.5;">Nothing was charged. The genie has stopped hunting this one.</div>`) +
    `<div style="text-align:center;margin:8px 0;">${button("Make a new wish", makeWishUrl)}</div>`;

  const html = shell({
    tagline: "Wish cancelled.",
    preheader: `Your wish "${wish.title}" is cancelled. Nothing was charged.`,
    inner,
    footer: signoff(),
  });

  return { subject, text, html };
}

// 7. COULDN'T FIND IT — transactional. Honest close when the hunt comes up empty.
function composeNotFound({ wish, makeWishUrl = "#", refineUrl = "" }) {
  const subject = `The genie came up empty — ${wish.title}`;
  const text = [
    `Straight talk: the genie couldn't land "${wish.title}" within your budget.`, "",
    `Wish #${wish.id}`,
    "",
    "Nothing was charged — that's the deal. No find, no fee.",
    "",
    "Your options:",
    "  • Raise the budget and we'll widen the net.",
    "  • Loosen the details (color, model year, condition) for more hits.",
    "  • Let it ride — we'll keep a passive eye out and ping you if it surfaces.",
    "",
    refineUrl ? `Adjust this wish: ${refineUrl}` : "",
    makeWishUrl ? `Or start fresh: ${makeWishUrl}` : "",
    "", "— The Genie",
  ].join("\n");

  const inner =
    card("Came up empty", `<div style="font-size:16px;font-weight:600;color:${C.text};">${esc(wish.title)}</div>
      <div style="font-size:13px;color:${C.muted};margin-top:6px;">Wish #${esc(wish.id)}</div>
      <div style="font-size:14px;color:${C.body};margin-top:12px;line-height:1.5;">Nothing was charged — that's the deal. <strong style="color:${C.gold};">No find, no fee.</strong></div>`) +
    card("Your options", `<ul style="margin:0;padding-left:18px;color:${C.body};font-size:13px;line-height:1.7;">
        <li>Raise the budget and we'll widen the net.</li>
        <li>Loosen the details (color, model year, condition) for more hits.</li>
        <li>Let it ride — we'll keep a passive eye out and ping you if it surfaces.</li>
      </ul>`) +
    `<div style="text-align:center;margin:8px 0;">
      ${refineUrl ? button("Adjust this wish", refineUrl) : ""}
      ${button("Start a new wish", makeWishUrl, { primary: !refineUrl })}
    </div>`;

  const html = shell({
    tagline: "No luck this time.",
    preheader: `We couldn't land "${wish.title}" — and you weren't charged.`,
    inner,
    footer: signoff(),
  });

  return { subject, text, html };
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

module.exports = {
  compose,
  composeVerification,
  composeWelcome,
  composeFound,
  composeReceipt,
  composeCancelled,
  composeNotFound,
};
