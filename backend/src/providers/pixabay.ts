import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import { getCachedSearch, setCachedSearch } from "./searchCache.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "./stockTypes.js";
import * as fixtures from "../fixtures/pixabay.fixtures.js";

// https://pixabay.com/api/docs/ (Video section). Video-only params — never the image-only
// ones (colors, image_type) that belong to the separate /api/ (image) endpoint.
const BASE = "https://pixabay.com/api/videos/";

export function isConfigured(): boolean {
  return env.PIXABAY_API_KEY.length > 0;
}

interface PixabayVideoRendition {
  url: string;
  width: number;
  height: number;
  size: number;
}

interface PixabayHit {
  id: number;
  pageURL: string;
  tags: string;
  duration: number;
  user: string;
  videos: Record<string, PixabayVideoRendition | undefined>;
}

interface PixabayResponse {
  total: number;
  totalHits: number;
  hits: PixabayHit[];
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!isConfigured()) {
    return { provider: "pixabay", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  try {
    const url = new URL(BASE);
    url.searchParams.set("key", env.PIXABAY_API_KEY);
    url.searchParams.set("q", "ocean");
    url.searchParams.set("per_page", "3");
    const res = await fetch(url);
    if (res.status === 400 || res.status === 403) {
      return { provider: "pixabay", state: "unauthorized", lastCheckedAt: new Date().toISOString(), lastError: `HTTP ${res.status}: invalid key or request`, details: {} };
    }
    if (res.status === 429) {
      return { provider: "pixabay", state: "quota_limited", lastCheckedAt: new Date().toISOString(), lastError: "HTTP 429 rate limited", details: {} };
    }
    if (!res.ok) {
      return { provider: "pixabay", state: "error", lastCheckedAt: new Date().toISOString(), lastError: `HTTP ${res.status}`, details: {} };
    }
    return {
      provider: "pixabay",
      state: "connected",
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      details: { rateLimitRemaining: res.headers.get("x-ratelimit-remaining"), rateLimitLimit: res.headers.get("x-ratelimit-limit") },
    };
  } catch (err) {
    return { provider: "pixabay", state: "error", lastCheckedAt: new Date().toISOString(), lastError: String(err instanceof Error ? err.message : err), details: {} };
  }
}

/** Picks the best available rendition by real area (width*height) — "large" is not guaranteed
 * to exist for every clip, so every declared rendition key is considered, never one assumed. */
function pickBestRendition(videos: Record<string, PixabayVideoRendition | undefined>): PixabayVideoRendition | undefined {
  const renditions = Object.values(videos).filter((v): v is PixabayVideoRendition => Boolean(v && v.url));
  if (renditions.length === 0) return undefined;
  return renditions.sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function toCandidate(hit: PixabayHit): UnifiedStockCandidate | undefined {
  const best = pickBestRendition(hit.videos);
  if (!best) return undefined;
  return {
    provider: "pixabay",
    providerAssetId: String(hit.id),
    sourcePageUrl: hit.pageURL,
    tags: hit.tags.split(",").map((t) => t.trim()).filter(Boolean),
    downloadRef: best.url,
    widthPx: best.width,
    heightPx: best.height,
    durationSeconds: hit.duration,
    license: "Pixabay Content License (https://pixabay.com/service/license/)",
    attribution: `Video by ${hit.user} from Pixabay`,
  };
}

/**
 * Searches Pixabay's real video endpoint. Distinguishes not_configured / rate_limited /
 * integration_error / zero_results / no_suitable_candidates / selected — never collapses a
 * real HTTP failure into "no results". Results are cached for 24h to cut repeat calls and
 * help stay under Pixabay's rate-limit window.
 */
export async function searchVideos(db: Database.Database, query: string, minWidth?: number, minHeight?: number): Promise<StockSearchOutcome> {
  if (!isConfigured()) return { kind: "not_configured" };

  const cacheExtra = `${minWidth ?? 0}x${minHeight ?? 0}`;
  const cached = getCachedSearch<PixabayResponse>(db, "pixabay", query, cacheExtra);
  const body = cached ?? (await fetchLive(query, minWidth, minHeight));
  if ("outcome" in body) return body.outcome; // a non-success outcome from the live fetch
  if (!cached) setCachedSearch(db, "pixabay", query, body, cacheExtra);

  if (body.hits.length === 0) return { kind: "zero_results" };
  const candidates = body.hits.map(toCandidate).filter((c): c is UnifiedStockCandidate => Boolean(c));
  if (candidates.length === 0) return { kind: "no_suitable_candidates", consideredCount: body.hits.length };
  return { kind: "selected", candidate: candidates[0]!, allCandidates: candidates };
}

async function fetchLive(query: string, minWidth?: number, minHeight?: number): Promise<PixabayResponse | { outcome: StockSearchOutcome }> {
  const url = new URL(BASE);
  url.searchParams.set("key", env.PIXABAY_API_KEY);
  url.searchParams.set("q", query.slice(0, 100));
  url.searchParams.set("video_type", "film");
  url.searchParams.set("safesearch", "true");
  url.searchParams.set("per_page", "20");
  if (minWidth) url.searchParams.set("min_width", String(minWidth));
  if (minHeight) url.searchParams.set("min_height", String(minHeight));

  const res = await fetch(url);
  if (res.status === 429) {
    const reset = res.headers.get("x-ratelimit-reset");
    return { outcome: { kind: "rate_limited", retryAfterSeconds: reset ? Number(reset) : undefined } };
  }
  if (res.status === 400 || res.status === 403) {
    return { outcome: { kind: "integration_error", message: `HTTP ${res.status}: ${await res.text()}`, retryable: false } };
  }
  if (!res.ok) {
    return { outcome: { kind: "integration_error", message: `HTTP ${res.status}: ${await res.text()}`, retryable: res.status >= 500 } };
  }
  return (await res.json()) as PixabayResponse;
}

export async function downloadCandidate(candidate: UnifiedStockCandidate, outDir: string, fileBaseName: string): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const res = await fetch(candidate.downloadRef);
  if (!res.ok) throw new ProviderError("pixabay", "download", `HTTP ${res.status} downloading asset ${candidate.providerAssetId}`, res.status >= 500);
  const localPath = join(outDir, `${fileBaseName}.mp4`);
  writeFileSync(localPath, Buffer.from(await res.arrayBuffer()));
  return localPath;
}

export function fixtureOutcome(query: string): StockSearchOutcome {
  const candidate = fixtures.videoSearchFixture(query);
  return { kind: "selected", candidate, allCandidates: [candidate] };
}
