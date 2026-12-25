import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

vi.mock("../src/providers/invideoAuth.js", () => ({
  loadStoredToken: () => null, // InVideo never reachable in these tests — isolates the Pixabay/Coverr/Pexels fallback chain
  getValidAccessToken: async () => "fake",
}));

const pixabaySearchVideos = vi.fn();
const pixabayDownloadCandidate = vi.fn();
const pixabayIsConfigured = vi.fn(() => false);

vi.mock("../src/providers/pixabay.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/pixabay.js")>("../src/providers/pixabay.js");
  return { ...actual, searchVideos: pixabaySearchVideos, downloadCandidate: pixabayDownloadCandidate, isConfigured: pixabayIsConfigured };
});

const coverrSearchVideos = vi.fn();
const coverrDownloadCandidate = vi.fn();
const coverrIsConfigured = vi.fn(() => false);

vi.mock("../src/providers/coverr.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/coverr.js")>("../src/providers/coverr.js");
  return { ...actual, searchVideos: coverrSearchVideos, downloadCandidate: coverrDownloadCandidate, isConfigured: coverrIsConfigured };
});

const { runAssets } = await import("../src/workflow/stageHandlers.js");
const { writeFixtureMp4 } = await import("../src/fixtures/mp4.fixtures.js");
const { openDb, closeDb } = await import("../src/db/client.js");
const { createEpisode, insertScene, insertAsset, updateScene, getAsset, listScenes } = await import("../src/db/repo.js");

let db: Database.Database;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kym-assets-fallback-test-"));
  db = openDb(dir);
  pixabaySearchVideos.mockReset();
  pixabayDownloadCandidate.mockReset();
  pixabayIsConfigured.mockReset().mockReturnValue(false);
  coverrSearchVideos.mockReset();
  coverrDownloadCandidate.mockReset();
  coverrIsConfigured.mockReset().mockReturnValue(false);
});

afterEach(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function seedScene() {
  const ep = createEpisode(db, { seedQuery: "test", targetSeconds: 15, aspectRatio: "16:9", shortsCount: 0 });
  insertScene(db, { episodeId: ep.id, segmentIndex: 0, canonicalText: "a boat at sea", speechText: "a boat at sea", searchTerms: ["fishing boat at sea", "ocean"] });
  return ep;
}

const CANDIDATE = {
  provider: "pixabay",
  providerAssetId: "px-1",
  sourcePageUrl: "https://pixabay.com/videos/px-1/",
  downloadRef: "https://cdn.pixabay.com/px-1.mp4",
  widthPx: 1920,
  heightPx: 1080,
  durationSeconds: 10,
  license: "Pixabay Content License",
  attribution: "Video by Someone from Pixabay",
};

describe("ASSETS fallback chain: InVideo -> Pixabay -> Coverr -> Pexels", () => {
  it("flags the scene with every provider's real outcome when nothing is configured — never silently empty", async () => {
    const ep = seedScene();
    await runAssets(db, ep.id, "16:9");
    const [scene] = listScenes(db, ep.id);
    expect(scene!.status).toBe("flagged");
    expect(scene!.flag_reason).toContain("invideo=disabled_by_policy");
    expect(scene!.flag_reason).toContain("pixabay=not_configured");
    expect(scene!.flag_reason).toContain("coverr=not_configured");
    expect(scene!.flag_reason).toContain("pexels=not_configured");
  });

  it("records a real Pixabay integration_error distinctly, then succeeds via Coverr — the failure is never masked as 'fixed' or as zero results", async () => {
    const ep = seedScene();
    pixabayIsConfigured.mockReturnValue(true);
    pixabaySearchVideos.mockResolvedValue({ kind: "integration_error", message: "HTTP 403: invalid key" });
    coverrIsConfigured.mockReturnValue(true);
    coverrSearchVideos.mockResolvedValue({ kind: "selected", candidate: { ...CANDIDATE, provider: "coverr" }, allCandidates: [{ ...CANDIDATE, provider: "coverr" }] });
    coverrDownloadCandidate.mockImplementation(async (_db: unknown, _candidate: unknown, _term: unknown, outDir: string, fileBase: string) => {
      const path = join(outDir, `${fileBase}.mp4`);
      writeFixtureMp4(path, 1920, 1080, 10);
      return path;
    });

    await runAssets(db, ep.id, "16:9");
    const [scene] = listScenes(db, ep.id);
    expect(scene!.status).toBe("sourced");
    const asset = getAsset(db, scene!.asset_id as string);
    expect(asset?.provider).toBe("coverr");

    const events = db.prepare("SELECT message FROM job_events WHERE episode_id = ? ORDER BY created_at ASC").all(ep.id) as { message: string }[];
    expect(events.some((e) => e.message.includes("pixabay") && e.message.includes("integration_error"))).toBe(true);
  });

  it("falls through to Coverr when Pixabay's search succeeds but the download/validation step fails", async () => {
    const ep = seedScene();
    pixabayIsConfigured.mockReturnValue(true);
    pixabaySearchVideos.mockResolvedValue({ kind: "selected", candidate: CANDIDATE, allCandidates: [CANDIDATE] });
    pixabayDownloadCandidate.mockRejectedValue(new Error("HTTP 404 downloading asset px-1"));
    coverrIsConfigured.mockReturnValue(true);
    coverrSearchVideos.mockResolvedValue({ kind: "selected", candidate: { ...CANDIDATE, provider: "coverr" }, allCandidates: [{ ...CANDIDATE, provider: "coverr" }] });
    coverrDownloadCandidate.mockImplementation(async (_db: unknown, _candidate: unknown, _term: unknown, outDir: string, fileBase: string) => {
      const path = join(outDir, `${fileBase}.mp4`);
      writeFixtureMp4(path, 1920, 1080, 10);
      return path;
    });

    await runAssets(db, ep.id, "16:9");
    const [scene] = listScenes(db, ep.id);
    expect(scene!.status).toBe("sourced");
    const asset = getAsset(db, scene!.asset_id as string);
    expect(asset?.provider).toBe("coverr");
  });

  it("resume: a scene already sourced with a real asset is left untouched — no provider is called again", async () => {
    const ep = seedScene();
    pixabayIsConfigured.mockReturnValue(true);
    coverrIsConfigured.mockReturnValue(true);
    const [scene] = listScenes(db, ep.id);
    const assetId = insertAsset(db, { provider: "coverr", providerAssetId: "already-done", kind: "video" });
    updateScene(db, scene!.id, { status: "sourced", asset_id: assetId });

    await runAssets(db, ep.id, "16:9");

    expect(pixabaySearchVideos).not.toHaveBeenCalled();
    expect(coverrSearchVideos).not.toHaveBeenCalled();
    const [reloaded] = listScenes(db, ep.id);
    expect(reloaded!.asset_id).toBe(assetId);
  });

  it("persists the real remote CDN URL (not the attribution page) as remote_media_url, so EDIT can pass it to InVideo as media_url", async () => {
    const ep = seedScene();
    pixabayIsConfigured.mockReturnValue(true);
    pixabaySearchVideos.mockResolvedValue({ kind: "selected", candidate: CANDIDATE, allCandidates: [CANDIDATE] });
    pixabayDownloadCandidate.mockImplementation(async (_candidate: unknown, outDir: string, fileBase: string) => {
      const path = join(outDir, `${fileBase}.mp4`);
      writeFixtureMp4(path, 1920, 1080, 10);
      return path;
    });

    await runAssets(db, ep.id, "16:9");
    const [scene] = listScenes(db, ep.id);
    const asset = getAsset(db, scene!.asset_id as string);
    expect(asset?.remote_media_url).toBe(CANDIDATE.downloadRef);
    expect(asset?.source_page_url).toBe(CANDIDATE.sourcePageUrl);
  });
});
