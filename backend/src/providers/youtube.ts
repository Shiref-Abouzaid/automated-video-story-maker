import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import * as fixtures from "../fixtures/youtube.fixtures.js";

const BASE = "https://www.googleapis.com/youtube/v3";

export interface YoutubeSearchResult {
  videoId: string;
  title: string;
  channelTitle: string;
  channelId: string;
  publishedAt: string;
}

export interface YoutubeVideoStats {
  videoId: string;
  viewCount: number | null; // null when the owner hid statistics — never fabricate a 0
  likeCount: number | null;
  publishedAt: string;
  channelId: string;
  title: string;
}

// Simple in-memory TTL cache to respect YouTube's daily quota (search.list costs 100 units).
const cache = new Map<string, { expiresAt: number; value: unknown }>();
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6h

function cacheGet<T>(key: string): T | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expiresAt < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return hit.value as T;
}

function cacheSet(key: string, value: unknown): void {
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

export function isConfigured(): boolean {
  return env.YOUTUBE_API_KEY.length > 0;
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!isConfigured()) {
    return { provider: "youtube", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  try {
    const url = new URL(`${BASE}/search`);
    url.searchParams.set("part", "snippet");
    url.searchParams.set("q", "test");
    url.searchParams.set("type", "video");
    url.searchParams.set("maxResults", "1");
    url.searchParams.set("key", env.YOUTUBE_API_KEY);
    const res = await fetch(url);
    if (res.status === 403) {
      const body = await res.text();
      const quota = /quota/i.test(body);
      return {
        provider: "youtube",
        state: quota ? "quota_limited" : "unauthorized",
        lastCheckedAt: new Date().toISOString(),
        lastError: body.slice(0, 300),
        details: {},
      };
    }
    if (!res.ok) {
      return {
        provider: "youtube",
        state: "error",
        lastCheckedAt: new Date().toISOString(),
        lastError: `HTTP ${res.status}`,
        details: {},
      };
    }
    return { provider: "youtube", state: "connected", lastCheckedAt: new Date().toISOString(), lastError: null, details: {} };
  } catch (err) {
    return {
      provider: "youtube",
      state: "error",
      lastCheckedAt: new Date().toISOString(),
      lastError: String(err instanceof Error ? err.message : err),
      details: {},
    };
  }
}

export async function searchCandidates(query: string, maxResults = 15): Promise<{ results: YoutubeSearchResult[]; fixture: boolean }> {
  if (!isConfigured()) {
    return { results: fixtures.searchFixture(query), fixture: true };
  }
  const cacheKey = `search:${query}:${maxResults}`;
  const cached = cacheGet<YoutubeSearchResult[]>(cacheKey);
  if (cached) return { results: cached, fixture: false };

  const url = new URL(`${BASE}/search`);
  url.searchParams.set("part", "snippet");
  url.searchParams.set("q", query);
  url.searchParams.set("type", "video");
  url.searchParams.set("maxResults", String(maxResults));
  url.searchParams.set("key", env.YOUTUBE_API_KEY);
  const res = await fetch(url);
  if (!res.ok) {
    throw new ProviderError("youtube", "search", `HTTP ${res.status}: ${await res.text()}`, res.status >= 500, undefined);
  }
  const body = (await res.json()) as {
    items: { id: { videoId: string }; snippet: { title: string; channelTitle: string; channelId: string; publishedAt: string } }[];
  };
  const results = body.items.map((i) => ({
    videoId: i.id.videoId,
    title: i.snippet.title,
    channelTitle: i.snippet.channelTitle,
    channelId: i.snippet.channelId,
    publishedAt: i.snippet.publishedAt,
  }));
  cacheSet(cacheKey, results);
  return { results, fixture: false };
}

export async function getVideoStats(videoIds: string[]): Promise<{ results: YoutubeVideoStats[]; fixture: boolean }> {
  if (videoIds.length === 0) return { results: [], fixture: false };
  if (!isConfigured()) {
    return { results: fixtures.statsFixture(videoIds), fixture: true };
  }
  const cacheKey = `stats:${videoIds.slice().sort().join(",")}`;
  const cached = cacheGet<YoutubeVideoStats[]>(cacheKey);
  if (cached) return { results: cached, fixture: false };

  const url = new URL(`${BASE}/videos`);
  url.searchParams.set("part", "statistics,snippet");
  url.searchParams.set("id", videoIds.join(","));
  url.searchParams.set("key", env.YOUTUBE_API_KEY);
  const res = await fetch(url);
  if (!res.ok) {
    throw new ProviderError("youtube", "videos.list", `HTTP ${res.status}: ${await res.text()}`, res.status >= 500, undefined);
  }
  const body = (await res.json()) as {
    items: {
      id: string;
      statistics: { viewCount?: string; likeCount?: string };
      snippet: { title: string; channelId: string; publishedAt: string };
    }[];
  };
  const results = body.items.map((i) => ({
    videoId: i.id,
    // statistics can be absent entirely when the owner disabled public counts; never default to 0.
    viewCount: i.statistics.viewCount !== undefined ? Number(i.statistics.viewCount) : null,
    likeCount: i.statistics.likeCount !== undefined ? Number(i.statistics.likeCount) : null,
    publishedAt: i.snippet.publishedAt,
    channelId: i.snippet.channelId,
    title: i.snippet.title,
  }));
  cacheSet(cacheKey, results);
  return { results, fixture: false };
}
