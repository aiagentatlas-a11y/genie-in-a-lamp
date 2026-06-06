// Clarifier — when the market scrub returns nothing useful, ask the LLM for
// 2-3 sharp follow-up questions tailored to the wish. The customer fills in
// the answers, then we re-scrub.
//
// Talks to the LiteLLM gateway on atlas-brain (sees claude-haiku for fastest
// TTFB). Cheap per-call; fires only when context is thin or the first scrub
// surfaced nothing.

const MODEL = process.env.CLARIFIER_MODEL || "claude-haiku";
const TIMEOUT_MS = 5000;

const SYSTEM_PROMPT = `You are the Genie's hunt assistant. The customer has asked you to find an item but their description is too vague to narrow it down on resale marketplaces (eBay, Etsy, Craigslist, etc).

Your job: ask 2-3 short, specific follow-up questions that would actually change the search results — brand, model year, exact condition, dimensions, color, material, edition, etc. Skip generic asks ("what are you looking for?"). Skip questions whose answer doesn't change pricing.

Output EXACTLY a JSON object of this shape, no markdown, no commentary:
{"questions":[{"label":"Short field label","placeholder":"Example answer or hint"}]}

Maximum 3 questions. Label is 1-4 words ("Brand", "Year", "Condition", "Cover color"). Placeholder is the example answer the customer would type ("Hasbro, 1985, mint in box").`;

async function getClarifyingQuestions({ title, description, baseUrl, apiKey }) {
  if (!baseUrl || !apiKey) {
    return { questions: defaultQuestions(), source: "static-fallback" };
  }

  const userMsg = `Item: ${title}\n${description ? `Customer notes: ${description}` : "Customer gave no description."}`;
  const body = {
    model: MODEL,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userMsg },
    ],
    max_tokens: 250,
    temperature: 0.4,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!r.ok) {
      return { questions: defaultQuestions(), source: `litellm-error-${r.status}` };
    }
    const data = await r.json();
    const text = data?.choices?.[0]?.message?.content || "";
    const parsed = parseQuestions(text);
    if (parsed.length === 0) {
      return { questions: defaultQuestions(), source: "parse-failed" };
    }
    return { questions: parsed, source: "llm" };
  } catch (e) {
    return {
      questions: defaultQuestions(),
      source: e.name === "AbortError" ? "litellm-timeout" : `litellm-${e.message || e}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

// Best-effort JSON extraction — models sometimes wrap output in code fences.
function parseQuestions(text) {
  if (!text) return [];
  const candidates = [text];
  const fence = text.match(/```(?:json)?\s*([\s\S]+?)```/);
  if (fence) candidates.unshift(fence[1]);
  const objMatch = text.match(/\{[\s\S]*\}/);
  if (objMatch) candidates.unshift(objMatch[0]);

  for (const c of candidates) {
    try {
      const j = JSON.parse(c);
      const arr = Array.isArray(j?.questions) ? j.questions : [];
      const cleaned = arr
        .map((q) => ({
          label: String(q.label || q.question || "").trim().slice(0, 40),
          placeholder: String(q.placeholder || q.example || q.hint || "").trim().slice(0, 80),
        }))
        .filter((q) => q.label);
      if (cleaned.length) return cleaned.slice(0, 3);
    } catch { /* try next candidate */ }
  }
  return [];
}

function defaultQuestions() {
  return [
    { label: "Brand or maker", placeholder: "e.g. Hasbro, Sony, vintage no-name" },
    { label: "Era or year",     placeholder: "e.g. 1980s, 2018, original" },
    { label: "Condition",       placeholder: "e.g. mint in box, worn, broken" },
  ];
}

// Take the customer's answers ({ "Brand": "Hasbro", ... }) and fold them into
// a description add-on we can re-scrub against.
function mergeAnswers(description, answers) {
  const tail = Object.entries(answers || {})
    .map(([k, v]) => (v && String(v).trim() ? `${k}: ${String(v).trim()}` : null))
    .filter(Boolean)
    .join("; ");
  if (!tail) return description || "";
  return [description, tail].filter(Boolean).join(" — ");
}

module.exports = { getClarifyingQuestions, mergeAnswers };
