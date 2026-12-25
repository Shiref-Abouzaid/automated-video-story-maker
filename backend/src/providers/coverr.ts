import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import { getCachedSearch, setCachedSearch } from "./searchCache.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "./stockTypes.js";
import * as fixtures from "../fixtures/coverr.fixtures.js";

// https://api.coverr.co/docs/auth/ , https://api.coverr.co/docs/videos/ , https://coverr.co/license
const BASE = "https://api.coverr.co/videos";
const FREE_TIER_REQUESTS_PER_HOUR = 50;

export function isConfigured(): boolean {
  return env.COVERR_API_KEY.length > 0;
}

function headers(): Record<string, string> {
  return { "x-api-key": env.COVERR_API_KEY };
}

interface CoverrHit {
  id: string;
  title?: string;
  tags?: string[];
  duration_millis?: number;
  width?: number;
  height?: number;
  is_premium?: boolean;
  is_ai_generated?: boolean;
  page_url?: string;
  urls: { mp4?: string; mp4_preview?: string; mp4_download?: string; poster?: string };
}

interface CoverrResponse {
  hits: CoverrHit[];
}

// A soft, per-process sliding-window guard for the free Demo tier's 50 requests/hour — not a
// guarantee across restarts or multiple processes, but enough to avoid the app itself hammering
// a rate-limited key. The real HTTP 429 (if any) is still always respected on top of this.
const requestTimestamps: number[] = [];

function withinFreeTierBudget(): boolean {
  const cutoff = Date.now() - 60 * 60 * 1000;
  while (requestTimestamps.length > 0 && requestTimestamps[0]! < cutoff) requestTimestamps.shift();
  return requestTimestamps.length < FREE_TIER_REQUESTS_PER_HOUR;
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!isConfigured()) {
    return { provider: "coverr", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  if (!withinFreeTierBudget()) {
    return { provider: "coverr", state: "quota_limited", lastCheckedAt: new Date().toISOString(), lastError: "Local free-tier budget (50 req/hr) exhausted", details: {} };
  }
  try {
    const url = new URL(BASE);
    url.searchParams.set("query", "ocean");
    url.searchParams.set("page_size", "3");
    requestTimestamps.push(Date.now());
    const res = await fetch(url, { headers: headers() });
    if (res.status === 401 || res.status === 403) {
      return { provider: "coverr", state: "unauthorized", lastCheckedAt: new Date().toISOString(), lastError: `HTTP ${res.status}`, details: {} };
    }
    if (res.status === 429) {
      return { provider: "coverr", state: "quota_limited", lastCheckedAt: new Date().toISOString(), lastError: "HTTP 429 rate limited", details: {} };
    }
    if (!res.ok) {
      return { provider: "coverr", state: "error", lastCheckedAt: new Date().toISOString(), lastError: `HTTP ${res.status}`, details: {} };
    }
    return { provider: "coverr", state: "connected", lastCheckedAt: new Date().toISOString(), lastError: null, details: {} };
  } catch (err) {
    return { provider: "coverr", state: "error", lastCheckedAt: new Date().toISOString(), lastError: String(err instanceof Error ? err.message : err), details: {} };
  }
}

function toCandidate(hit: CoverrHit): UnifiedStockCandidate | undefined {
  // Never render mp4_preview as final footage — only mp4_download is the real licensed file.
  const downloadUrl = hit.urls.mp4_download;
  if (!downloadUrl) return undefined;
  return {
    provider: "coverr",
    providerAssetId: hit.id,
    sourcePageUrl: hit.page_url,
    title: hit.title,
    tags: hit.tags,
    previewUrl: hit.urls.mp4_preview,
    downloadRef: downloadUrl,
    widthPx: hit.width ?? 0, // unknown until probed after download if the API omits it
    heightPx: hit.height ?? 0,
    durationSeconds: hit.duration_millis ? hit.duration_millis / 1000 : 0,
    license: "Coverr free-tier license (https://coverr.co/license) — free, non-premium, non-AI-generated footage only",
    attribution: hit.title ? `"${hit.title}" via Coverr (coverr.co)` : "Video via Coverr (coverr.co)",
  };
}

export async function searchVideos(db: Database.Database, query: string, pageSize = 10): Promise<StockSearchOutcome> {
  if (!isConfigured()) return { kind: "not_configured" };
  if (!withinFreeTierBudget()) return { kind: "rate_limited" };

  const cached = getCachedSearch<CoverrResponse>(db, "coverr", query, String(pageSize));
  const body = cached ?? (await fetchLive(query, pageSize));
  if ("outcome" in body) return body.outcome;
  if (!cached) setCachedSearch(db, "coverr", query, body, String(pageSize));

  if (body.hits.length === 0) return { kind: "zero_results" };
  const candidates = body.hits.map(toCandidate).filter((c): c is UnifiedStockCandidate => Boolean(c));
  if (candidates.length === 0) return { kind: "no_suitable_candidates", consideredCount: body.hits.length };
  return { kind: "selected", candidate: candidates[0]!, allCandidates: candidates };
}

async function fetchLive(query: string, pageSize: number): Promise<CoverrResponse | { outcome: StockSearchOutcome }> {
  const url = new URL(BASE);
  url.searchParams.set("query", query);
  url.searchParams.set("page_size", String(pageSize));
  url.searchParams.set("urls", "true");
  // Explicitly free, non-AI footage only, per the documented filter syntax.
  url.searchParams.set("filters", "is_premium:false,is_ai_generated:false");

  requestTimestamps.push(Date.now());
  const res = await fetch(url, { headers: headers() });
  if (res.status === 429) {
    const reset = res.headers.get("x-ratelimit-reset") ?? res.headers.get("retry-after");
    return { outcome: { kind: "rate_limited", retryAfterSeconds: reset ? Number(reset) : undefined } };
  }
  if (res.status === 401 || res.status === 403) {
    return { outcome: { kind: "integration_error", message: `HTTP ${res.status}: ${await res.text()}`, retryable: false } };
  }
  if (!res.ok) {
    return { outcome: { kind: "integration_error", message: `HTTP ${res.status}: ${await res.text()}`, retryable: res.status >= 500 } };
  }
  return (await res.json()) as CoverrResponse;
}

/**
 * Downloads the real mp4_download file. If the signed URL has expired (403/410), re-searches
 * once (bypassing the cache) for a fresh URL rather than trying to patch the expired one, per
 * "refresh expired URLs rather than modifying tokens".
 */
export async function downloadCandidate(db: Database.Database, candidate: UnifiedStockCandidate, query: string, outDir: string, fileBaseName: string): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  let url = candidate.downloadRef;
  let res = await fetch(url);
  if ((res.status === 403 || res.status === 410) && isConfigured()) {
    const fresh = await fetchLive(query, 10);
    if (!("outcome" in fresh)) {
      const refreshed = fresh.hits.find((h) => h.id === candidate.providerAssetId)?.urls.mp4_download;
      if (refreshed) {
        url = refreshed;
        res = await fetch(url);
      }
    }
  }
  if (!res.ok) throw new ProviderError("coverr", "download", `HTTP ${res.status} downloading asset ${candidate.providerAssetId}`, res.status >= 500);
  const localPath = join(outDir, `${fileBaseName}.mp4`);
  writeFileSync(localPath, Buffer.from(await res.arrayBuffer()));
  return localPath;
}

export function fixtureOutcome(query: string): StockSearchOutcome {
  const candidate = fixtures.videoSearchFixture(query);
  return { kind: "selected", candidate, allCandidates: [candidate] };
}
