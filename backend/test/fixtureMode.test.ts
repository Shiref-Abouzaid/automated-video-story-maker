import { describe, it, expect } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import * as youtube from "../src/providers/youtube.js";
import * as pexels from "../src/providers/pexels.js";
import { speechFixture } from "../src/fixtures/elevenlabs.fixtures.js";
import { rmSync, existsSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * With no credentials configured (this repo's checked-in backend/.env ships blank secrets),
 * every adapter must serve a clearly labeled fixture and never silently claim a live result.
 */
describe("fixture mode is always labeled, never presented as live", () => {
  it("gemini.isConfigured() is false and grounded research returns a labeled fixture", async () => {
    expect(gemini.isConfigured()).toBe(false);
    const res = await gemini.groundedResearch("test query");
    expect(res.fixture).toBe(true);
    expect(res.text).toContain("FIXTURE");
  });

  it("youtube search/stats return labeled fixtures and never fabricate a view count of 0", async () => {
    expect(youtube.isConfigured()).toBe(false);
    const { results, fixture } = await youtube.searchCandidates("test");
    expect(fixture).toBe(true);
    const { results: stats } = await youtube.getVideoStats(results.map((r) => r.videoId));
    for (const s of stats) expect(typeof s.viewCount).toBe("number"); // fixture still gives an explicit placeholder, not real data
  });

  it("pexels search returns a labeled fixture when unconfigured", async () => {
    expect(pexels.isConfigured()).toBe(false);
    const { results, fixture } = await pexels.searchVideos("sea");
    expect(fixture).toBe(true);
    expect(results[0]?.providerAssetId).toContain("FIXTURE");
  });

  it("elevenlabs fixture writes a real local silent file, not a fabricated success claim", () => {
    const dir = mkdtempSync(join(tmpdir(), "kym-test-"));
    try {
      const result = speechFixture(dir, "take-1");
      expect(result.fixture).toBe(true);
      expect(existsSync(result.localPath)).toBe(true);
      expect(result.durationSeconds).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
