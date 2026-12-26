export interface PronunciationEntry {
  word: string;
  alias: string;
}

/**
 * Builds TTS-facing speech text from canonical script text by substituting whole-word
 * matches found in the (owner-curated, per-word) pronunciation dictionary. Never a blanket
 * find/replace on a single letter — each entry only fires on an exact word match, and the
 * canonical text passed in is returned unchanged for captions.
 */
export function applyPronunciationDictionary(canonicalText: string, entries: PronunciationEntry[]): string {
  if (entries.length === 0) return canonicalText;
  let speech = canonicalText;
  for (const entry of entries) {
    if (!entry.word) continue;
    const escaped = entry.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // \b ignores Arabic, so word edges are spelled out: no letter, mark or digit on either side.
    speech = speech.replace(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${escaped}(?![\\p{L}\\p{M}\\p{N}])`, "gu"), () => entry.alias);
  }
  return speech;
}

/** Spelling that ignores vowel marks, hamza forms and final ة/ه or ى/ي, so "ميّه" and "مية" are one word. */
function plain(word: string): string {
  return word
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة$/, "ه")
    .replace(/ى$/, "ي");
}

/** Whether a word from the script is the noted word, alone or behind و ف ب ل ال. (ك is left out: it would turn كمية into مية.) */
export function noteMatches(noted: string, word: string): boolean {
  const target = plain(noted);
  const found = plain(word);
  if (!target || !found.endsWith(target)) return false;
  return /^(?:[وف]?(?:[بل]?(?:ال)?|لل))$/.test(found.slice(0, found.length - target.length));
}
