import type Database from "better-sqlite3";
import * as gemini from "../providers/gemini.js";
import { commitReservation, releaseReservation, reserveBudget } from "../budget/ledger.js";
import { applyPronunciationDictionary, noteMatches } from "../util/pronunciation.js";

export interface PronunciationNote {
  id: string;
  word: string;
  alias: string; // a fixed respelling, or "" to let the writer decide from the notes
  notes: string | null;
}

export function listNotes(db: Database.Database): PronunciationNote[] {
  return db.prepare("SELECT id, word, alias, notes FROM pronunciation_dictionary WHERE active = 1 ORDER BY created_at DESC").all() as PronunciationNote[];
}

const SPEECH_SCHEMA = {
  type: "object",
  properties: { lines: { type: "array", items: { type: "string" } } },
  required: ["lines"],
};

/**
 * Keeps only the changes the owner asked for: a word may be respelled only where it matches one of
 * his notes. Anything else the model touched goes back to the original. Undefined when the line no
 * longer lines up word for word, since captions are timed by word position.
 */
export function mergeNotedWords(original: string, rewritten: string, notes: PronunciationNote[]): string | undefined {
  const next = rewritten.trim().split(/\s+/);
  if (next.length !== original.trim().split(/\s+/).length) return undefined;
  let i = 0;
  return original.replace(/\S+/g, (word) => {
    const candidate = next[i++]!;
    return notes.some((n) => noteMatches(n.word, word)) ? candidate : word;
  });
}

/**
 * Turns script lines into what the voice reads. Notes with a description are judged in context
 * ("مية" is water in one line and a hundred in the next); notes with only a respelling are applied
 * as they are. The script and captions keep their own spelling.
 */
export async function toSpeech(db: Database.Database, lines: string[], episodeId?: string): Promise<{ spoken: string[]; unresolved: boolean }> {
  const notes = listNotes(db);
  const contextual = notes.filter((n) => n.notes && lines.some((l) => l.split(/\s+/).some((w) => noteMatches(n.word, w))));
  let spoken = lines;
  let unresolved = false;

  if (contextual.length > 0) {
    if (!gemini.isConfigured()) unresolved = true;
    else {
      const prompt =
        `السطور دي هيقراها صوت آلي بالعامية المصرية القاهرية. فيه كلمات بينطقها غلط، وصاحب القناة كتب ملاحظة على كل واحدة:\n` +
        contextual.map((n) => `- "${n.word}": ${n.notes}${n.alias ? ` (اكتبها كده: ${n.alias})` : ""}`).join("\n") +
        `\n\nلكل مرة تظهر فيها كلمة من دول (حتى لو قبلها و أو ف أو ب أو ل أو ال):\n` +
        `1) افهم معناها من الجملة، وشوف الملاحظة بتنطبق عليها هنا ولا لأ.\n` +
        `2) لو بتنطبق، اكتبها بتشكيل كامل يجبر القارئ على النطق الصح. لو التشكيل مش كفاية، غيّر إملاءها هي بس.\n` +
        `3) لو مابتنطبقش، سيبها زي ما هي.\n` +
        `ممنوع تلمس أي كلمة تانية، أو تزود أو تنقص أو تدمج كلمات، أو تغيّر علامات الترقيم. رجّع نفس عدد السطور بنفس الترتيب.\n\n` +
        JSON.stringify(lines);
      const estimate = gemini.estimateResearchCost(prompt);
      const reservationId = reserveBudget(db, { ...estimate, provider: "gemini", description: "Pronunciation in context", episodeId });
      try {
        const { data } = await gemini.extractStructured<{ lines?: string[] }>(prompt, SPEECH_SCHEMA);
        commitReservation(db, reservationId);
        const merged = lines.map((l, i) => mergeNotedWords(l, data.lines?.[i] ?? "", contextual));
        unresolved = merged.some((m) => m === undefined);
        spoken = lines.map((l, i) => merged[i] ?? l);
      } catch (err) {
        releaseReservation(db, reservationId);
        throw err;
      }
    }
  }
  const fixed = notes.filter((n) => n.alias && !n.notes);
  return { spoken: spoken.map((l) => applyPronunciationDictionary(l, fixed)), unresolved };
}
