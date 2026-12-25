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
