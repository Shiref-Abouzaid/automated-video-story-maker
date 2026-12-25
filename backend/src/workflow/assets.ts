import type Database from "better-sqlite3";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { getAsset, insertAsset, listScenes, updateScene } from "../db/repo.js";
import * as coverr from "../providers/coverr.js";
import * as pixabay from "../providers/pixabay.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "../providers/stockTypes.js";
import { probeMedia } from "../util/ffmpeg.js";
import { deriveBoundedQueries } from "../util/visualQuery.js";
import { emitJobEvent } from "./events.js";
import { RESOLUTIONS, type AspectRatio } from "./videoFormat.js";

type Scene = ReturnType<typeof listScenes>[number];

const candidateKey = (c: { provider: string; providerAssetId: string }) => `${c.provider}:${c.providerAssetId}`;

/** Clips the owner swapped out of this scene; never offered to it again. */
export function rejectedClips(scene: Scene): string[] {
  return scene.constraints_json ? ((JSON.parse(scene.constraints_json) as { rejected?: string[] }).rejected ?? []) : [];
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
    .filter(({ c }) => !skip.has(candidateKey(c)))
    .sort((a, b) => a.score - b.score)
    .map(({ c }) => c);
}

/**
 * Gives every scene a licensed clip saved on this machine. Scenes that already have one are left
 * alone, so resuming costs nothing. Returns the scenes that still have none, each flagged with why.
 */
export async function runAssets(db: Database.Database, episodeId: string, aspect: AspectRatio): Promise<{ missing: number[] }> {
  const { widthPx, heightPx } = RESOLUTIONS[aspect];
  const outDir = join(env.DATA_DIR, "episodes", episodeId, "assets");
  const providers = [
    { name: "pixabay", on: pixabay.isConfigured(), search: (q: string) => pixabay.searchVideos(db, q, widthPx, heightPx) },
    { name: "coverr", on: coverr.isConfigured(), search: (q: string) => coverr.searchVideos(db, q) },
  ];
  // A bad key or a rate limit won't fix itself between scenes: note it once and move on.
  const down = new Map<string, string>(providers.filter((p) => !p.on).map((p) => [p.name, "not_configured"]));
  const missing: number[] = [];

  const used = new Set<string>();
  for (const scene of listScenes(db, episodeId)) {
    const asset = sceneHasClip(db, scene) ? getAsset(db, scene.asset_id!) : undefined;
    if (asset?.provider_asset_id) used.add(candidateKey({ provider: asset.provider, providerAssetId: asset.provider_asset_id }));
  }

  const log = (message: string, type: "log" | "needs_review" = "log") => emitJobEvent(db, { episodeId, stage: "ASSETS", type, message });

  for (const scene of listScenes(db, episodeId)) {
    if (sceneHasClip(db, scene)) continue;
    const label = `مشهد ${scene.segment_index + 1}`;
    const needSeconds = scene.start_ms !== null && scene.end_ms !== null ? (scene.end_ms - scene.start_ms) / 1000 : 5;
    const skip = new Set([...used, ...rejectedClips(scene)]);
    const queries = deriveBoundedQueries({
      visualIntent: scene.visual_intent ?? undefined,
      canonicalText: scene.canonical_text,
      searchTermsHint: scene.search_terms_json ? (JSON.parse(scene.search_terms_json) as string[]) : [],
    });

    let found = false;
    // The most specific words are tried everywhere before falling back to broader ones.
    search: for (const query of queries) {
      for (const provider of providers) {
        if (down.has(provider.name)) continue;
        let outcome: StockSearchOutcome;
        try {
          outcome = await provider.search(query);
        } catch (err) {
          outcome = { kind: "integration_error", message: String(err instanceof Error ? err.message : err), retryable: true };
        }
        if (outcome.kind === "integration_error" || outcome.kind === "rate_limited") {
          down.set(provider.name, outcome.kind);
          log(`${provider.name} وقف: ${outcome.kind}${outcome.kind === "integration_error" ? ` (${outcome.message.slice(0, 160)})` : ""}`, "needs_review");
          continue;
        }
        if (outcome.kind !== "selected") {
          log(`${label}: ${provider.name} "${query}" ${outcome.kind}`);
          continue;
        }
        for (const candidate of rankCandidates(outcome.allCandidates, aspect, needSeconds, skip).slice(0, 3)) {
          if (await saveClip(db, scene, candidate, query, outDir, log)) {
            used.add(candidateKey(candidate));
            log(`${label}: لقطة من ${provider.name} بكلمة "${query}" (${outcome.allCandidates.length} نتيجة)`);
            found = true;
            break search;
          }
        }
      }
    }

    if (!found) {
      const why = down.size > 0 ? ` (${[...down].map(([p, r]) => `${p}: ${r}`).join("، ")})` : "";
      updateScene(db, scene.id, { status: "flagged", asset_id: null, flag_reason: `مفيش لقطة لـ "${queries.join('" / "')}"${why}` });
      missing.push(scene.segment_index);
    }
  }
  return { missing };
}

async function saveClip(
  db: Database.Database,
  scene: Scene,
  candidate: UnifiedStockCandidate,
  query: string,
  outDir: string,
  log: (m: string) => void
): Promise<boolean> {
  const name = `scene-${scene.segment_index}-${candidate.provider}-${candidate.providerAssetId.replace(/[^\w-]/g, "")}`;
  const expected = join(outDir, `${name}.mp4`);
  try {
    const localPath =
      candidate.provider === "pixabay" ? await pixabay.downloadCandidate(candidate, outDir, name) : await coverr.downloadCandidate(db, candidate, query, outDir, name);
    const info = await probeMedia(localPath);
    if (info.widthPx <= 0 || info.durationSeconds <= 0) throw new Error("not a usable video");
    const assetId = insertAsset(db, {
      provider: candidate.provider,
      providerAssetId: candidate.providerAssetId,
      kind: "video",
      localPath,
      sourcePageUrl: candidate.sourcePageUrl,
      remoteMediaUrl: candidate.downloadRef,
      creator: candidate.attribution,
      license: { type: candidate.license, attribution: candidate.attribution },
    });
    updateScene(db, scene.id, { status: "sourced", asset_id: assetId, flag_reason: null });
    return true;
  } catch (err) {
    rmSync(expected, { force: true });
    log(`مشهد ${scene.segment_index + 1}: تنزيل ${candidate.provider}:${candidate.providerAssetId} فشل: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
    return false;
  }
}
