import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import * as fixtures from "../fixtures/pexels.fixtures.js";

const BASE = "https://api.pexels.com";

export interface PexelsVideoCandidate {
  providerAssetId: string;
  sourcePageUrl: string;
  creator: string;
  width: number;
  height: number;
  durationSeconds: number;
  previewImageUrl: string;
  downloadUrl: string; // the actual licensed full video file, not the preview
  license: "Pexels License"; // https://www.pexels.com/license/
}

export function isConfigured(): boolean {
  return env.PEXELS_API_KEY.length > 0;
}

function headers() {
  return { Authorization: env.PEXELS_API_KEY };
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!isConfigured()) {
    return { provider: "pexels", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  try {
    const res = await fetch(`${BASE}/videos/search?query=sea&per_page=1`, { headers: headers() });
    if (res.status === 401) {
      return { provider: "pexels", state: "unauthorized", lastCheckedAt: new Date().toISOString(), lastError: "Invalid API key", details: {} };
    }
    if (!res.ok) {
      return { provider: "pexels", state: "error", lastCheckedAt: new Date().toISOString(), lastError: `HTTP ${res.status}`, details: {} };
    }
    const remaining = res.headers.get("x-ratelimit-remaining");
    return {
      provider: "pexels",
      state: "connected",
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      details: { rateLimitRemaining: remaining },
    };
  } catch (err) {
    return {
      provider: "pexels",
      state: "error",
      lastCheckedAt: new Date().toISOString(),
      lastError: String(err instanceof Error ? err.message : err),
      details: {},
    };
  }
}

export async function searchVideos(
  query: string,
  perPage = 10,
  orientation: "landscape" | "portrait" = "landscape"
): Promise<{ results: PexelsVideoCandidate[]; fixture: boolean }> {
  if (!isConfigured()) {
    return { results: fixtures.videoSearchFixture(query), fixture: true };
  }
  const url = new URL(`${BASE}/videos/search`);
  url.searchParams.set("query", query);
  url.searchParams.set("per_page", String(perPage));
  url.searchParams.set("orientation", orientation);
  const res = await fetch(url, { headers: headers() });
  if (!res.ok) {
    throw new ProviderError("pexels", "search", `HTTP ${res.status}: ${await res.text()}`, res.status >= 500);
  }
  const body = (await res.json()) as {
    videos: {
      id: number;
      url: string;
      user: { name: string };
      width: number;
      height: number;
      duration: number;
      image: string;
      video_files: { link: string; quality: string; width: number; height: number; file_type: string }[];
    }[];
  };
  const results = body.videos.map((v) => {
    // Prefer a file whose own orientation matches the request — the search-level "orientation"
    // filter picks matching source clips, but individual video_files can still vary.
    const matchesOrientation = (f: { width: number; height: number }) =>
      orientation === "landscape" ? f.width >= f.height : f.height >= f.width;
    const mp4Files = v.video_files.filter((f) => f.file_type === "video/mp4");
    const best =
      mp4Files.filter(matchesOrientation).sort((a, b) => b.width * b.height - a.width * a.height)[0] ??
      mp4Files.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return {
      providerAssetId: String(v.id),
      sourcePageUrl: v.url,
      creator: v.user.name,
      width: v.width,
      height: v.height,
      durationSeconds: v.duration,
      previewImageUrl: v.image,
      downloadUrl: best?.link ?? v.video_files[0]?.link ?? "",
      license: "Pexels License" as const,
    };
  });
  return { results, fixture: false };
}

export async function downloadAsset(candidate: PexelsVideoCandidate, outDir: string, fileBaseName: string): Promise<string> {
  mkdirSync(outDir, { recursive: true });
  const res = await fetch(candidate.downloadUrl);
  if (!res.ok) throw new ProviderError("pexels", "download", `HTTP ${res.status} downloading asset ${candidate.providerAssetId}`, true);
  const buf = Buffer.from(await res.arrayBuffer());
  const localPath = join(outDir, `${fileBaseName}.mp4`);
  writeFileSync(localPath, buf);
  return localPath;
}
