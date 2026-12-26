import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import { getCachedSearch, setCachedSearch } from "./searchCache.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "./stockTypes.js";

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
  duration?: string; // seconds
  max_width?: number;
  max_height?: number;
  is_vertical?: boolean;
  thumbnail?: string;
  poster?: string;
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
    previewUrl: hit.thumbnail ?? hit.poster ?? hit.urls.poster,
    downloadRef: downloadUrl,
    widthPx: hit.max_width ?? 0,
    heightPx: hit.max_height ?? 0,
    durationSeconds: Number(hit.duration) || 0,
    license: "Coverr free-tier license (https://coverr.co/license) — free, non-premium, non-AI-generated footage only",
    attribution: hit.title ? `"${hit.title}" via Coverr (coverr.co)` : "Video via Coverr (coverr.co)",
  };
}

export async function searchVideos(db: Database.Database, query: string, pageSize = 25): Promise<StockSearchOutcome> {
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
    const message = await res.text();
    if (/limit/i.test(message)) return { outcome: { kind: "rate_limited" } }; // the free 50 an hour, answered as a 403
    return { outcome: { kind: "integration_error", message: `HTTP ${res.status}: ${message}`, retryable: false } };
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
    const fresh = await fetchLive(query, 25);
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

/**
 * Clips already seen in earlier searches whose title or tags carry every word of the query. Costs
 * no request, so it answers first and keeps working when the hourly limit is used up.
 */
export function searchSeen(db: Database.Database, query: string): UnifiedStockCandidate[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const rows = db.prepare("SELECT response_json FROM stock_search_cache WHERE provider = 'coverr' ORDER BY created_at DESC LIMIT 400").all() as { response_json: string }[];
  const found = new Map<string, UnifiedStockCandidate>();
  for (const row of rows) {
    for (const hit of (JSON.parse(row.response_json) as CoverrResponse).hits ?? []) {
      const about = `${hit.title ?? ""} ${(hit.tags ?? []).join(" ")}`.toLowerCase().split(/[^a-z]+/);
      if (found.has(hit.id) || !words.every((w) => about.some((a) => a === w || a === `${w}s` || `${a}s` === w))) continue;
      const candidate = toCandidate(hit);
      if (candidate) found.set(hit.id, candidate);
    }
  }
  return [...found.values()];
}
