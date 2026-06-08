// Auto-pilot: turn a finished market scrub into a *drafted* offer and ping the
// operator (Telegram) with one-click "send it / reject" links. The operator
// still rubber-stamps — nothing reaches the customer until they tap "send it".
//
// Pricing rule (the default margin guard): offer the item at the lower of the
// customer's max budget and the market median. If the median is ABOVE the
// customer's cap, we'd be sourcing at a loss or hunting the cheap end — so we
// DON'T auto-draft; the wish stays 'pending' for manual handling.

const fmt = (n) => Number(n).toFixed(2);

// Build a drafted offer from a wish + its market scrub. Returns null (with a
// logged reason) when confidence is too low to put money behind it.
function draftOffer(wish, market) {
  if (!market || !market.ok || !market.verdict) {
    return { skip: "no usable market scrub" };
  }
  const median = market.verdict.median;
  const maxPrice = wish.maxPrice;
  if (!Number.isFinite(median) || median <= 0) {
    return { skip: "scrub returned no median price" };
  }
  if (median > maxPrice) {
    return { skip: `median $${fmt(median)} exceeds customer cap $${fmt(maxPrice)} — would lose money` };
  }

  // Best buyable candidate: results are already sorted priced-first.
  const results = market.results || [];
  const candidate = results.find((r) => (r.prices || []).length > 0) || results[0] || null;
  if (!candidate) {
    return { skip: "no candidate listing in scrub" };
  }

  const price = +Math.min(maxPrice, median).toFixed(2);
  return {
    price,                                   // item price we'll charge
    source: null,                            // blog/news hosts aren't a real
                                             // store — don't show as "Source"
                                             // to the customer; operator sees
                                             // the candidate in Telegram instead
    condition: null,                         // unknown until operator confirms
    notes: null,                             // keep customer-facing note clean
    candidate: {                             // operator-only detail (Telegram)
      title: candidate.title || "(untitled listing)",
      host: candidate.host || "",
      url: candidate.url || "",
    },
    verdict: market.verdict,
  };
}

// Send the operator a Telegram with the draft + inline Send/Reject buttons.
async function notifyOperator({ wish, draft, sendUrl, rejectUrl, botToken, chatId, timeoutMs = 8000 }) {
  if (!botToken || !chatId) return { ok: false, error: "telegram not configured" };

  const fee = wish.serviceFee || 0;
  const total = draft.price + fee;
  const v = draft.verdict || {};
  const lines = [
    `🧞 *Wish #${wish.id}* — draft offer ready`,
    ``,
    `*${escMd(wish.title)}*`,
    draft.candidate.title ? `↳ ${escMd(draft.candidate.title)} _(${escMd(draft.candidate.host)})_` : "",
    ``,
    `Proposed: *$${fmt(draft.price)}* item + $${fmt(fee)} fee = *$${fmt(total)}* to customer`,
    `Customer cap: $${fmt(wish.maxPrice)}  ·  comps $${fmt(v.low)}–$${fmt(v.high)} (median $${fmt(v.median)})`,
    `Your margin ≈ the $${fmt(fee)} fee (sourcing at ~median)`,
  ].filter(Boolean);

  const body = {
    chat_id: chatId,
    text: lines.join("\n"),
    parse_mode: "Markdown",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[
        { text: "✅ Send it", url: sendUrl },
        { text: "🗑 Reject", url: rejectUrl },
      ]],
    },
  };

  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const j = await r.json().catch(() => ({}));
    return j.ok ? { ok: true } : { ok: false, error: j.description || `http ${r.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    clearTimeout(t);
  }
}

// Telegram Markdown (v1) escaping for the dynamic bits we interpolate.
function escMd(s) {
  return String(s || "").replace(/([_*`\[])/g, "\\$1");
}

// Plain-text Telegram message (no markdown, no buttons) — used for the
// post-payment fulfillment alert where the body is a free-form address.
async function sendTelegram(text, { botToken, chatId, timeoutMs = 8000 } = {}) {
  if (!botToken || !chatId) return { ok: false, error: "telegram not configured" };
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: controller.signal,
    });
    const j = await r.json().catch(() => ({}));
    return j.ok ? { ok: true } : { ok: false, error: j.description || `http ${r.status}` };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    clearTimeout(t);
  }
}

module.exports = { draftOffer, notifyOperator, sendTelegram };
