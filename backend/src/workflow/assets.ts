import type Database from "better-sqlite3";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { getAsset, getEpisode, getScene, insertAsset, latestCheckpoint, listScenes, saveCheckpoint, updateScene } from "../db/repo.js";
import * as coverr from "../providers/coverr.js";
import * as gemini from "../providers/gemini.js";
import * as pixabay from "../providers/pixabay.js";
import * as wikimedia from "../providers/wikimedia.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "../providers/stockTypes.js";
import { probeMedia } from "../util/ffmpeg.js";
import { deriveBoundedQueries } from "../util/visualQuery.js";
import { GOOD_ENOUGH, otherQueries, planMissingVisuals, scoreClips } from "./clipReview.js";
import { emitJobEvent } from "./events.js";
import { RESOLUTIONS, type AspectRatio } from "./videoFormat.js";

type Scene = ReturnType<typeof listScenes>[number];

const POOL_SIZE = 14; // enough choice for one review, and within Coverr's free 50 searches an hour

interface Choice {
  clip: UnifiedStockCandidate;
  query: string;
  score: number | null; // null when there is no Gemini key to judge with
}

/** Kept per scene: clips the owner turned down, and the runners-up, best first. */
interface ClipMemory {
  rejected: string[];
  next: Choice[];
}

const REASONS: Record<string, string> = {
  not_configured: "مفتاحه مش موجود",
  rate_limited: "وصل لحد البحث المجاني، وبيرجع خلال ساعة",
  integration_error: "رفض الطلب، راجع مفتاحه",
};

const clipKey = (c: { provider: string; providerAssetId: string }) => `${c.provider}:${c.providerAssetId}`;

function memoryOf(scene: Scene): ClipMemory {
  const saved = scene.constraints_json ? (JSON.parse(scene.constraints_json) as Partial<ClipMemory>) : {};
  return { rejected: saved.rejected ?? [], next: saved.next ?? [] };
}

export function sceneHasClip(db: Database.Database, scene: Scene): boolean {
  const asset = scene.asset_id ? getAsset(db, scene.asset_id) : undefined;
  return Boolean(asset?.local_path && existsSync(asset.local_path));
}

/** Search order is the provider's own relevance; the right shape and enough length can move a
 * clip up a few places, but never past clearly better matches. */
export function rankCandidates(candidates: UnifiedStockCandidate[], aspect: AspectRatio, needSeconds: number, skip: Set<string>): UnifiedStockCandidate[] {
  const portrait = aspect === "9:16";
  return candidates
    .map((c, i) => ({
      c,
      score: i - (c.heightPx > 0 && c.heightPx > c.widthPx === portrait ? 3 : 0) - (c.durationSeconds >= needSeconds ? 3 : 0),
    }))
    .filter(({ c }) => !skip.has(clipKey(c)))
    .sort((a, b) => a.score - b.score)
    .map(({ c }) => c);
}

/** Finds, judges and downloads clips for one episode. */
class ClipFinder {
  private readonly down = new Map<string, string>();
  private readonly busy = new Set<string>();
  private readonly topic: string;
  private readonly outDir: string;

  constructor(
    private readonly db: Database.Database,
    private readonly episodeId: string,
    private readonly aspect: AspectRatio
  ) {
    this.topic = getEpisode(db, episodeId)?.seed_query ?? "";
    this.outDir = join(env.DATA_DIR, "episodes", episodeId, "assets");
    if (!pixabay.isConfigured()) this.down.set("pixabay", "not_configured");
    if (!coverr.isConfigured()) this.down.set("coverr", "not_configured");
  }

  log(message: string, type: "log" | "needs_review" = "log") {
    emitJobEvent(this.db, { episodeId: this.episodeId, stage: "ASSETS", type, message });
  }

  /** Why sources are missing from the search, in the owner's words. */
  get unavailable(): string {
    const busy = [...this.busy].filter((p) => !this.down.has(p)).map((p) => `${p}: زحمة دلوقتي، جرّب بعد دقيقة`);
    return [...[...this.down].map(([p, why]) => `${p}: ${REASONS[why] ?? why}`), ...busy].join("، ");
  }

  usedElsewhere(scene: Scene): Set<string> {
    const used = new Set<string>();
    for (const s of listScenes(this.db, this.episodeId)) {
      const asset = s.id !== scene.id && s.asset_id ? getAsset(this.db, s.asset_id) : undefined;
      if (asset?.provider_asset_id) used.add(clipKey({ provider: asset.provider, providerAssetId: asset.provider_asset_id }));
    }
    return used;
  }

  private async search(name: string, query: string): Promise<UnifiedStockCandidate[]> {
    if (this.down.has(name)) return [];
    const { widthPx, heightPx } = RESOLUTIONS[this.aspect];
    let outcome: StockSearchOutcome;
    try {
      outcome =
        name === "wikimedia"
          ? await wikimedia.searchImages(this.db, query)
          : name === "pixabay"
            ? await pixabay.searchVideos(this.db, query, widthPx, heightPx)
            : await coverr.searchVideos(this.db, query);
    } catch (err) {
      outcome = { kind: "integration_error", message: String(err instanceof Error ? err.message : err), retryable: true };
    }
    if (outcome.kind === "integration_error" && outcome.retryable) {
      this.busy.add(name); // this search failed, but the next one may well get through
      return [];
    }
    if ((outcome.kind === "integration_error" || outcome.kind === "rate_limited") && !this.down.has(name)) {
      // A bad key or a rate limit won't fix itself between scenes: note it once and move on.
      this.down.set(name, outcome.kind);
      const detail = outcome.kind === "integration_error" ? outcome.message : outcome.detail;
      this.log(`${name} وقف: ${REASONS[outcome.kind]}${detail ? ` (${detail.slice(0, 160)})` : ""}`, "needs_review");
    }
    return outcome.kind === "selected" ? outcome.allCandidates : [];
  }

  /** Candidates from every source, judged by looking at them, best first. */
  async choose(scene: Scene, archive: string[], stock: string[], skip: Set<string>): Promise<Choice[]> {
    const need = scene.start_ms !== null && scene.end_ms !== null ? (scene.end_ms - scene.start_ms) / 1000 : 5;
    const pool = new Map<string, Choice>();
    const add = (clips: UnifiedStockCandidate[], query: string, max: number) => {
      for (const clip of clips.slice(0, max)) if (pool.size < POOL_SIZE && !pool.has(clipKey(clip))) pool.set(clipKey(clip), { clip, query, score: null });
    };
    const photos = async (q: string) => (await this.search("wikimedia", q)).filter((c) => !skip.has(clipKey(c)));
    for (const q of archive) if (pool.size < 7) add(await photos(q), q, 4);
    for (const q of stock) {
      if (pool.size >= POOL_SIZE) break;
      const seen = coverr.searchSeen(this.db, q);
      const fresh = (clips: UnifiedStockCandidate[]) => clips.filter((c) => !skip.has(clipKey(c))).length;
      // Coverr's free searches are few; enough known clips for these words make a new one pointless.
      const [a, b] = await Promise.all([this.search("pixabay", q), fresh(seen) >= 6 ? seen : this.search("coverr", q).then((live) => [...live, ...seen])]);
      add(rankCandidates([...a, ...b], this.aspect, need, skip), q, 4);
    }
    // Free video libraries are thin on history and on anything unusual; Commons rarely is.
    for (const q of stock) if (pool.size < POOL_SIZE) add(await photos(q), q, 3);
    const choices = [...pool.values()];
    if (choices.length === 0 || !gemini.isConfigured()) return choices;
    try {
      const scores = await scoreClips(this.db, this.episodeId, this.topic, scene, choices.map((c) => c.clip));
      choices.forEach((c, i) => (c.score = scores[i]!));
      choices.sort((a, b) => b.score! - a.score!); // stable: equal scores keep their search order
    } catch (err) {
      this.log(`مراجعة اللقطات ماكملتش: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`, "needs_review");
    }
    return choices;
  }

  /** The planned searches first; if nothing fits, one more round with new words. */
  async chooseWithRetry(scene: Scene, skip: Set<string>): Promise<Choice[]> {
    const stock = deriveBoundedQueries({
      visualIntent: scene.visual_intent ?? undefined,
      canonicalText: scene.canonical_text,
      searchTermsHint: scene.search_terms_json ? (JSON.parse(scene.search_terms_json) as string[]) : [],
    });
    const first = await this.choose(scene, (scene.archive_query ?? "").split("|").map((q) => q.trim()).filter(Boolean).slice(0, 3), stock, skip);
    if (!gemini.isConfigured() || (first[0]?.score ?? 0) >= GOOD_ENOUGH) return first;
    let more: string[] = [];
    try {
      more = await otherQueries(this.db, this.episodeId, this.topic, scene, stock);
    } catch (err) {
      this.log(`كلمات بحث جديدة ماجتش: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`);
    }
    const seen = new Set([...skip, ...first.map((c) => clipKey(c.clip))]);
    const second = more.length > 0 ? await this.choose(scene, [], more.flatMap((q) => deriveBoundedQueries({ canonicalText: "", searchTermsHint: [q] }).slice(0, 1)), seen) : [];
    return [...first, ...second].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  }

  /** Saves the first choice that downloads properly and remembers the rest for the owner's swaps. */
  async take(scene: Scene, choices: Choice[], rejected: string[], askedFor = false): Promise<Choice | undefined> {
    for (const [i, choice] of choices.entries()) {
      // A swap must be an improvement; the owner's current clip beats a plainly wrong one.
      if (askedFor && choice.score !== null && choice.score < 3) break;
      const assetId = await this.download(scene, choice);
      if (!assetId) continue;
      const next = choices.slice(i + 1).filter((c) => c.score === null || c.score >= 3);
      updateScene(this.db, scene.id, {
        asset_id: assetId,
        status: "sourced",
        flag_reason: !askedFor && choice.score !== null && choice.score < GOOD_ENOUGH ? "مالقيتش لقطة مظبوطة، ودي الأقرب. جرّب كلمة بحث من عندك" : null,
        constraints_json: JSON.stringify({ rejected, next } satisfies ClipMemory),
      });
      return choice;
    }
    return undefined;
  }

  private async download(scene: Scene, { clip, query }: Choice): Promise<string | undefined> {
    const name = `scene-${scene.segment_index}-${clip.provider}-${clip.providerAssetId.replace(/[^\w-]/g, "")}`;
    try {
      const localPath =
        clip.provider === "wikimedia"
          ? await wikimedia.downloadCandidate(clip, this.outDir, name)
          : clip.provider === "pixabay"
            ? await pixabay.downloadCandidate(clip, this.outDir, name)
            : await coverr.downloadCandidate(this.db, clip, query, this.outDir, name);
      if (clip.kind !== "image") {
        const info = await probeMedia(localPath);
        if (info.widthPx <= 0 || info.durationSeconds <= 0) throw new Error("not a usable video");
      }
      return insertAsset(this.db, {
        provider: clip.provider,
        providerAssetId: clip.providerAssetId,
        kind: clip.kind ?? "video",
        localPath,
        sourcePageUrl: clip.sourcePageUrl,
        remoteMediaUrl: clip.downloadRef,
        creator: clip.attribution,
        license: { type: clip.license, attribution: clip.attribution },
      });
    } catch (err) {
      for (const ext of ["mp4", "jpg"]) rmSync(join(this.outDir, `${name}.${ext}`), { force: true });
      this.log(`مشهد ${scene.segment_index + 1}: تنزيل ${clipKey(clip)} فشل: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
      return undefined;
    }
  }
}

/**
 * Gives every scene a licensed clip or photo saved on this machine. Scenes that already have one
 * are left alone, so resuming costs nothing. Returns the scenes for which nothing at all was found.
 */
export async function runAssets(db: Database.Database, episodeId: string, aspect: AspectRatio): Promise<{ missing: number[] }> {
  if (listScenes(db, episodeId).every((s) => sceneHasClip(db, s))) return { missing: [] };
  const finder = new ClipFinder(db, episodeId, aspect);
  try {
    await planMissingVisuals(db, episodeId, getEpisode(db, episodeId)?.seed_query ?? "");
  } catch (err) {
    finder.log(`تخطيط المشاهد ماكملش: ${String(err instanceof Error ? err.message : err).slice(0, 160)}`, "needs_review");
  }
  const missing: number[] = [];
  const scenes = listScenes(db, episodeId);
  const todo = scenes.filter((s) => !sceneHasClip(db, s));
  // Looking is slow and downloading is quick: judge three scenes at a time, then take in order,
  // so that two scenes never end up with the same clip.
  const choices = new Map<string, Choice[]>();
  const queue = [...todo];
  await Promise.all(
    [1, 2, 3].map(async () => {
      for (let scene = queue.shift(); scene; scene = queue.shift()) {
        choices.set(scene.id, await finder.chooseWithRetry(scene, new Set([...finder.usedElsewhere(scene), ...memoryOf(scene).rejected])));
      }
    })
  );
  for (const scene of todo) {
    const used = finder.usedElsewhere(scene);
    const taken = await finder.take(scene, choices.get(scene.id)!.filter((c) => !used.has(clipKey(c.clip))), memoryOf(scene).rejected);
    if (taken) {
      const judged = taken.score === null ? "" : `، مناسبة ${taken.score} من 10`;
      finder.log(`مشهد ${scene.segment_index + 1} من ${scenes.length}: ${taken.clip.kind === "image" ? "صورة" : "لقطة"} من ${taken.clip.provider} بكلمة "${taken.query}"${judged}`);
    } else {
      updateScene(db, scene.id, { status: "flagged", asset_id: null, flag_reason: `مفيش أي لقطة للمشهد ده${finder.unavailable ? ` (${finder.unavailable})` : ""}` });
      missing.push(scene.segment_index);
    }
  }
  return { missing };
}

/**
 * Replaces one scene's clip and nothing else: the video is rebuilt only when the owner asks. With
 * no search words it takes the next best clip already judged, so most swaps are instant and free.
 * Returns why not, keeping the current clip, when nothing else was found.
 */
export async function swapClip(db: Database.Database, episodeId: string, sceneId: string, aspect: AspectRatio, query?: string): Promise<{ ok: true } | { ok: false; unavailable: string }> {
  rememberRendered(db, episodeId, false);
  const finder = new ClipFinder(db, episodeId, aspect);
  let scene = getScene(db, sceneId)!;
  const memory = memoryOf(scene);
  const current = scene.asset_id ? getAsset(db, scene.asset_id) : undefined;
  const rejected = [...memory.rejected];
  if (current?.provider_asset_id) rejected.push(clipKey({ provider: current.provider, providerAssetId: current.provider_asset_id }));
  const skip = new Set([...finder.usedElsewhere(scene), ...rejected]);

  const answer = (taken: Choice | undefined) => (taken ? { ok: true as const } : { ok: false as const, unavailable: finder.unavailable });

  if (query) {
    const words = deriveBoundedQueries({ canonicalText: "", searchTermsHint: [query] });
    return answer(await finder.take(scene, await finder.choose(scene, [query], words.length > 0 ? words : [query.toLowerCase()], skip), rejected, true));
  }
  const ready = memory.next.filter((c) => !skip.has(clipKey(c.clip)) && (c.score === null || c.score >= GOOD_ENOUGH));
  if (await finder.take(scene, ready, rejected)) return { ok: true };
  await planMissingVisuals(db, episodeId, getEpisode(db, episodeId)?.seed_query ?? "").catch(() => undefined);
  scene = getScene(db, sceneId)!;
  const choices = await finder.chooseWithRetry(scene, skip);
  return answer(await finder.take(scene, choices.filter((c) => c.score === null || c.score >= 3), rejected));
}

const clipsNow = (db: Database.Database, episodeId: string) => listScenes(db, episodeId).map((s) => s.asset_id);

/** Notes which clips the finished video holds. Without `renderedNow`, only fills in for videos made
 * before this note existed, and only if the scenes have not been swapped yet. */
export function rememberRendered(db: Database.Database, episodeId: string, renderedNow = true): void {
  if (renderedNow || !latestCheckpoint(db, episodeId, "EDIT")) saveCheckpoint(db, episodeId, "EDIT", { clips: clipsNow(db, episodeId) });
}

/** True when clips changed after the video was made. */
export function videoOutdated(db: Database.Database, episodeId: string): boolean {
  const rendered = latestCheckpoint(db, episodeId, "EDIT") as { clips?: (string | null)[] } | undefined;
  return Boolean(rendered?.clips) && JSON.stringify(rendered!.clips) !== JSON.stringify(clipsNow(db, episodeId));
}
