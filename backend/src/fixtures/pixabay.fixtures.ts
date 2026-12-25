import type { UnifiedStockCandidate } from "../providers/stockTypes.js";

export function videoSearchFixture(query: string): UnifiedStockCandidate {
  return {
    provider: "pixabay",
    providerAssetId: "FIXTURE_PIXABAY_1",
    sourcePageUrl: `https://pixabay.com/videos/fixture/?q=${encodeURIComponent(query)}`,
    tags: [query],
    downloadRef: "https://example.org/fixture-pixabay-video.mp4",
    widthPx: 1920,
    heightPx: 1080,
    durationSeconds: 12,
    license: "Pixabay Content License (https://pixabay.com/service/license/)",
    attribution: "Video by FIXTURE Creator from Pixabay",
  };
}
