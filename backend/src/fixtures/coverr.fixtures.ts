import type { UnifiedStockCandidate } from "../providers/stockTypes.js";

export function videoSearchFixture(query: string): UnifiedStockCandidate {
  return {
    provider: "coverr",
    providerAssetId: "FIXTURE_COVERR_1",
    sourcePageUrl: "https://coverr.co/videos/fixture",
    title: `FIXTURE: ${query}`,
    tags: [query],
    previewUrl: "https://example.org/fixture-coverr-preview.mp4",
    downloadRef: "https://example.org/fixture-coverr-video.mp4",
    widthPx: 1920,
    heightPx: 1080,
    durationSeconds: 10,
    license: "Coverr free-tier license (https://coverr.co/license) — free, non-premium, non-AI-generated footage only",
    attribution: `"FIXTURE: ${query}" via Coverr (coverr.co)`,
  };
}
