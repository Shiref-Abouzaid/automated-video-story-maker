/**
 * Turns a scene's visual description into a bounded sequence of short, English, stock-search
 * queries — never the raw narration, a story headline, or a research question. Enforced here
 * in the backend regardless of what the script-writing model produced, since that model's
 * output is a hint, not something this app trusts blindly for a cost-affecting call.
 */

const STOPWORDS = new Set(
  (
    "a an the of in on at to from with and or is was were his her he she they it this that who " +
    "which as for by into onto over under near far during while after before then than so very " +
    "just also still yet not no nor be been being has have had do does did will would can could " +
    "should may might must i you we me us my your our their its there here when where how what " +
    "inside outside above below behind between through across around along beside besides among upon " +
    "stranded trapped found seen shown shows showing scene story claim claims fact facts check " +
    "checking checked viral breaking report reported reportedly according true false debunk " +
    "debunked myth legend allegedly rumor rumour headline today yesterday tonight year years " +
    "month months week weeks day days ago later story's famous known known-for incident event"
  ).split(/\s+/)
);

// Currency / monetary-claim words — avoided as queries even though not geographic or dated.
const MONEY_WORDS = new Set(
  "dollar dollars usd cent cents pound pounds euro euros price cost paid million billion thousand hundred".split(/\s+/)
);

// Spelled-out cardinal numbers — these carry no visual meaning on their own and often appear
// in dates ("nineteen forty three") or monetary claims ("three hundred dollars").
const NUMBER_WORDS = new Set(
  (
    "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen " +
    "sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety"
  ).split(/\s+/)
);

// Generic, non-visual modifiers — real but not something a stock search benefits from; the
// goal is the concrete subject/action, not a qualifier of it.
const GENERIC_MODIFIERS = new Set(
  (
    "complete entire whole various several certain specific particular general main central " +
    "actual real true huge massive sudden quick slow final initial original recent current " +
    "modern old young new single simple basic normal typical common usual special extra"
  ).split(/\s+/)
);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/** Drops stopwords, pure numbers/years, currency terms and fact-check/news meta-words — the
 * categories the spec calls out — leaving only concrete content words, in original order. */
function contentWords(text: string): string[] {
  return tokenize(text).filter((w) => {
    if (STOPWORDS.has(w)) return false;
    if (MONEY_WORDS.has(w)) return false;
    if (NUMBER_WORDS.has(w)) return false;
    if (GENERIC_MODIFIERS.has(w)) return false;
    if (/^\d+$/.test(w)) return false; // bare numbers/years
    if (w.length < 3) return false; // drop stray short fragments
    return true;
  });
}

export interface VisualQueryInput {
  /** The model's own short visual description of what's on screen — preferred over narration. */
  visualIntent?: string;
  /** The scene's spoken narration — used only as a last-resort source; may contain names, dates, claims. */
  canonicalText: string;
  /** Hints the script-writing model already proposed — validated/sanitized, never trusted as-is. */
  searchTermsHint?: string[];
}

/** Builds a bounded (max 4), deduplicated, ordered-specific-to-general list of 1-2 English-word
 * queries. Never returns a query derived by simply truncating a long sentence — every query
 * passes through the content-word filter above first. */
export function deriveBoundedQueries(input: VisualQueryInput, maxQueries = 4): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();

  const broader: string[] = [];

  // Takes the FIRST two content words as the specific query. The second of the pair (typically
  // the head noun, "prison rooftop" -> "rooftop") is kept as a broader fallback, used only after
  // every specific query: "rope" alone finds jump ropes.
  function addFromWords(words: string[]) {
    const pair = words.slice(0, 2);
    const query = pair.join(" ");
    if (query && !seen.has(query)) {
      seen.add(query);
      queries.push(query);
    }
    if (pair.length === 2) broader.push(pair[1]!);
  }

  for (const hint of input.searchTermsHint ?? []) {
    if (queries.length >= maxQueries) break;
    const words = contentWords(hint);
    if (words.length === 0) continue;
    addFromWords(words);
  }

  // A sentence yields clumsy pairs ("lone tiny"), so it only stands in for missing hints.
  if (queries.length < 2 && input.visualIntent) {
    addFromWords(contentWords(input.visualIntent));
  }

  if (queries.length === 0) {
    // Last resort only — the raw narration may carry names/dates/claims, so this is filtered
    // exactly as hard as any other source, never sent verbatim.
    addFromWords(contentWords(input.canonicalText));
  }

  return [...queries, ...new Set(broader.filter((w) => !seen.has(w)))].slice(0, maxQueries);
}
