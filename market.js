// Market scrub — synchronous Brave Search call against the user's wish.
// Returns comp listings + a price verdict so the customer gets realistic
// expectations the moment they hit submit, instead of a dead "your wish is queued."

const BRAVE_URL = "https://api.search.brave.com/res/v1/web/search";
const RESULTS_TO_FETCH = 10;
const RESULTS_TO_SHOW = 5;

// Strip $ amounts the user typed; we want the system to come back with
// real prices, not echo our own.
function clean(s) { return (s || "").replace(/\$\s?[\d,.]+/g, "").trim(); }

// Two query variants. First pass is title + short description + "for sale price"
// — unquoted, broad recall. If that returns 0 hits, fall back to title-only with
// marketplace bias.
function buildPrimaryQuery(title, description) {
  const t = clean(title);
  const d = clean(description);
  const bits = [t];
  if (d && d.length <= 140) bits.push(d);
  bits.push("for sale price");
  return bits.filter(Boolean).join(" ");
}

function buildFallbackQuery(title) {
  return `${clean(title)} for sale ebay OR mercari OR etsy OR craigslist`;
}

// Pull dollar-shaped numbers from a string. Ignores prices < $5 to skip
// taxes / shipping / accessory mentions; clamps absurdly high (>$1M) to
// avoid SKUs/IDs masquerading as prices.
function extractPrices(text) {
  if (!text) return [];
  const matches = text.match(/\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?(?!\d)/g) || [];
  const out = [];
  for (const m of matches) {
    const n = parseFloat(m.replace(/[$,\s]/g, ""));
    if (Number.isFinite(n) && n >= 5 && n <= 1_000_000) out.push(n);
  }
  return out;
}

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function verdictFor(maxPrice, comps) {
  if (!comps.length) {
    return {
      tone: "unknown",
      headline:
        "No public listings turned up — your wish has been queued for a private hunt. The genie will reach out within 24 hours.",
    };
  }
  const lo = Math.min(...comps);
  const hi = Math.max(...comps);
  const mid = median(comps);

  let tone, headline;
  if (maxPrice >= hi) {
    tone = "easy";
    headline = `Plenty of room. Comparables run $${fmt(lo)}–$${fmt(hi)} (median $${fmt(mid)}).`;
  } else if (maxPrice >= mid) {
    tone = "realistic";
    headline = `Realistic — comps run $${fmt(lo)}–$${fmt(hi)}; your $${fmt(maxPrice)} sits at or above the median ($${fmt(mid)}).`;
  } else if (maxPrice >= lo) {
    tone = "tight";
    headline = `Tight. Comps cluster $${fmt(lo)}–$${fmt(hi)} (median $${fmt(mid)}); you'd be hunting the cheap end.`;
  } else {
    tone = "unrealistic";
    headline = `Too lean. Comps start around $${fmt(lo)} and run to $${fmt(hi)} — your ceiling is below the floor.`;
  }
  return { tone, headline, low: lo, high: hi, median: mid, sample: comps.length };
}

function fmt(n) {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

async function braveSearch(query, apiKey, timeoutMs) {
  const url = `${BRAVE_URL}?q=${encodeURIComponent(query)}&count=${RESULTS_TO_FETCH}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { Accept: "application/json", "X-Subscription-Token": apiKey },
      signal: controller.signal,
    });
    if (!r.ok) return { error: `brave http ${r.status}`, results: [] };
    const data = await r.json();
    return { results: data?.web?.results || [] };
  } catch (e) {
    return {
      error: e.name === "AbortError" ? "timeout" : (e.message || String(e)),
      results: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

async function scrub({ title, description, maxPrice, apiKey, timeoutMs = 6000 }) {
  if (!apiKey) {
    return { ok: false, error: "BRAVE_API_KEY missing", verdict: null, results: [] };
  }

  // Primary query: relaxed, picks up the broadest signal
  const primary = buildPrimaryQuery(title, description || "");
  let { results: rawResults, error: searchError } = await braveSearch(primary, apiKey, timeoutMs);
  let queryUsed = primary;

  // Fallback: if primary returned 0 hits, retry with a marketplace-biased query
  if (!searchError && rawResults.length === 0) {
    const fallback = buildFallbackQuery(title);
    if (fallback !== primary) {
      const second = await braveSearch(fallback, apiKey, timeoutMs);
      if (second.results.length > 0) {
        rawResults = second.results;
        queryUsed = fallback;
      }
    }
  }

  const query = queryUsed;
  if (searchError) {
    return { ok: false, error: searchError, query, verdict: null, results: [] };
  }

  // Pull prices out of every result's title + description; pick the cleanest 5 to display.
  const allPrices = [];
  const shaped = rawResults.map((hit) => {
    const desc = (hit.description || "").replace(/<\/?strong>/gi, "");
    const prices = extractPrices(`${hit.title} ${desc}`);
    allPrices.push(...prices);
    return {
      title: (hit.title || "").trim(),
      url: hit.url,
      snippet: desc.slice(0, 220),
      host: safeHost(hit.url),
      prices,
    };
  });

  // Prefer results that surfaced a price, then by order Brave returned them
  shaped.sort((a, b) => (b.prices.length > 0) - (a.prices.length > 0));

  return {
    ok: true,
    query,
    verdict: verdictFor(maxPrice, allPrices),
    results: shaped.slice(0, RESULTS_TO_SHOW),
  };
}

function safeHost(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}

module.exports = { scrub };
