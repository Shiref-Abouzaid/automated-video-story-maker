import type Database from "better-sqlite3";
import { commitReservation, releaseReservation, reserveBudget } from "../budget/ledger.js";
import { listScenes, updateScene } from "../db/repo.js";
import * as gemini from "../providers/gemini.js";
import type { UnifiedStockCandidate } from "../providers/stockTypes.js";
import { fetchPreview } from "../providers/wikimedia.js";

type Scene = ReturnType<typeof listScenes>[number];

/** Scores at or above this are shown as a match; below it, only as the closest thing found. */
export const GOOD_ENOUGH = 6;

async function charged<T>(db: Database.Database, episodeId: string, description: string, prompt: string, imageCount: number, call: () => Promise<T>): Promise<T> {
  // Low-resolution images cost about 280 tokens each, which is what 1,120 characters are priced at.
  const estimate = gemini.estimateResearchCost(prompt + " ".repeat(imageCount * 1120));
  const id = reserveBudget(db, { ...estimate, provider: "gemini", description, episodeId });
  try {
    const result = await call();
    commitReservation(db, id);
    return result;
  } catch (err) {
    releaseReservation(db, id);
    throw err;
  }
}

async function loadPreview(c: UnifiedStockCandidate): Promise<{ mimeType: string; data: string } | undefined> {
  if (!c.previewUrl) return undefined;
  try {
    const res = await (c.provider === "wikimedia" ? fetchPreview(c.previewUrl) : fetch(c.previewUrl, { signal: AbortSignal.timeout(15_000) }));
    const mimeType = res.headers.get("content-type")?.split(";")[0] ?? "";
    if (!res.ok || !/^image\/(jpeg|png|webp)$/.test(mimeType)) return undefined;
    return { mimeType, data: Buffer.from(await res.arrayBuffer()).toString("base64") };
  } catch {
    return undefined;
  }
}

/** Gemini looks at a still from every candidate and scores how well it shows this line. */
export async function scoreClips(db: Database.Database, episodeId: string, topic: string, scene: Scene, clips: UnifiedStockCandidate[]): Promise<number[]> {
  const previews = await Promise.all(clips.map(loadPreview));
  const seen = clips.map((_, i) => i).filter((i) => previews[i]);
  const scores = clips.map(() => 0);
  if (seen.length === 0) return scores;
  const prompt =
    `You choose footage for a true-story video about: ${topic}\n` +
    `The narrator says (Egyptian Arabic): "${scene.canonical_text}"\n` +
    `Planned picture: ${scene.visual_intent ?? "(none)"}\n\n` +
    `Score each numbered picture from 0 to 10 for being on screen during this line:\n` +
    `9-10 shows the real person, place or object of the story, or exactly the planned picture.\n` +
    `6-8 clearly fits the moment and mood; a viewer would not question it.\n` +
    `3-5 only loosely related.\n` +
    `0-2 wrong subject, or wrong era or setting (modern cities, phones, gyms, offices in a historical story), or cheerful when the line is grim.\n` +
    `Also 0-2 for pictures that are mostly text, documents, maps, logos or watermarks, or that show gore.\n` +
    `Judge what is visible, not the title. Return one score for every number.`;
  const { data } = await charged(db, episodeId, "Reviewing clips", prompt, seen.length, () =>
    gemini.reviewImages<{ scores?: { number?: number; score?: number }[] }>(
      prompt,
      seen.map((i) => ({ label: `Picture ${i + 1}: ${clips[i]!.title ?? clips[i]!.tags?.slice(0, 6).join(", ") ?? ""}`, ...previews[i]! })),
      {
        type: "object",
        properties: { scores: { type: "array", items: { type: "object", properties: { number: { type: "integer" }, score: { type: "integer" } }, required: ["number", "score"] } } },
        required: ["scores"],
      }
    )
  );
  for (const s of data.scores ?? []) if (s.number !== undefined && previews[s.number - 1]) scores[s.number - 1] = Math.max(0, Math.min(10, s.score ?? 0));
  return scores;
}

const TERMS = { type: "array", items: { type: "string" } };

/** Fresh stock searches after the first ones brought nothing that fits. */
export async function otherQueries(db: Database.Database, episodeId: string, topic: string, scene: Scene, tried: string[]): Promise<string[]> {
  const prompt =
    `A true-story video about: ${topic}\nThe narrator says (Egyptian Arabic): "${scene.canonical_text}"\nPlanned picture: ${scene.visual_intent ?? ""}\n` +
    `These free-stock searches found nothing suitable: ${tried.join(", ")}\n` +
    `Give 3 different searches of one or two English words each, for common footage that would still fit the moment: the setting, the weather, a detail or the mood. No names.`;
  const { data } = await charged(db, episodeId, "New clip searches", prompt, 0, () =>
    gemini.extractStructured<{ searches?: string[] }>(prompt, { type: "object", properties: { searches: TERMS }, required: ["searches"] })
  );
  return data.searches ?? [];
}

/** Plans pictures for scenes that have none yet: lines the owner wrote or changed, and old episodes. */
export async function planMissingVisuals(db: Database.Database, episodeId: string, topic: string): Promise<void> {
  const scenes = listScenes(db, episodeId).filter((s) => !s.search_terms_json || s.archive_query === null);
  if (scenes.length === 0 || !gemini.isConfigured()) return;
  const prompt =
    `Plan one picture for each narration line (Egyptian Arabic) of a true-story video about: ${topic}\n` +
    `For each line, in the same order, return:\n` +
    `- visualIntent: one short English sentence describing what is visible on screen.\n` +
    `- searchTerms: 3 free-stock searches, each one or two English words for something common and visible (place, object, action). No names or dates.\n` +
    `- archiveQuery: 1-3 English searches for a real historical photo on Wikimedia Commons, separated by |, from exact to broad: the actual person, ship, place or event by name, then the same kind of thing from that time (e.g. "Poon Lim|life raft 1942|merchant ship sinking"), or "" when a generic shot suits the line better.\n\n` +
    JSON.stringify(scenes.map((s) => s.canonical_text));
  const { data } = await charged(db, episodeId, "Planning pictures", prompt, 0, () =>
    gemini.extractStructured<{ shots?: { visualIntent?: string; searchTerms?: string[]; archiveQuery?: string }[] }>(prompt, {
      type: "object",
      properties: {
        shots: {
          type: "array",
          items: { type: "object", properties: { visualIntent: { type: "string" }, searchTerms: TERMS, archiveQuery: { type: "string" } }, required: ["visualIntent", "searchTerms", "archiveQuery"] },
        },
      },
      required: ["shots"],
    })
  );
  scenes.forEach((scene, i) => {
    const shot = data.shots?.[i];
    if (!shot) return;
    updateScene(db, scene.id, {
      archive_query: shot.archiveQuery ?? "",
      ...(scene.search_terms_json ? {} : { visual_intent: shot.visualIntent ?? null, search_terms_json: JSON.stringify(shot.searchTerms ?? []) }),
    });
  });
}
