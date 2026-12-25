import type { PexelsVideoCandidate } from "../providers/pexels.js";

export function videoSearchFixture(query: string): PexelsVideoCandidate[] {
  const base: PexelsVideoCandidate = {
    providerAssetId: "FIXTURE_PEXELS_1",
    sourcePageUrl: "https://www.pexels.com/fixture/",
    creator: "FIXTURE Creator",
    width: 1920,
    height: 1080,
    durationSeconds: 10,
    previewImageUrl: "https://example.org/fixture-preview.jpg",
    downloadUrl: "https://example.org/fixture-video.mp4",
    license: "Pexels License",
  };
  return [{ ...base, sourcePageUrl: `${base.sourcePageUrl}?q=${encodeURIComponent(query)}` }];
}
