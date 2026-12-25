import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

vi.mock("../src/providers/invideoAuth.js", () => ({
  loadStoredToken: () => ({ accessToken: "fake", refreshToken: "fake", expiresAt: Date.now() + 1e9 }),
  getValidAccessToken: async () => "fake",
}));

const createProject = vi.fn();
const getTimelineClips = vi.fn();
const getTimelineAudioClips = vi.fn();
const getTimelineOverview = vi.fn();
const getTimelineTracks = vi.fn();
const getTimelineAudioTracks = vi.fn();
const createTimeline = vi.fn();
const addMedia = vi.fn();
const editTimeline = vi.fn();
const startUpload = vi.fn();
const readProject = vi.fn();
const searchStockLibrary = vi.fn();

vi.mock("../src/providers/invideo.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/invideo.js")>("../src/providers/invideo.js");
  return {
    ...actual,
    createProject,
    getTimelineClips,
    getTimelineAudioClips,
    getTimelineOverview,
    getTimelineTracks,
    getTimelineAudioTracks,
    createTimeline,
    addMedia,
    editTimeline,
    startUpload,
    readProject,
    searchStockLibrary,
  };
});

const pixabaySearchVideos = vi.fn();
const pixabayDownloadCandidate = vi.fn();
const pixabayIsConfigured = vi.fn(() => false);

vi.mock("../src/providers/pixabay.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/pixabay.js")>("../src/providers/pixabay.js");
  return { ...actual, searchVideos: pixabaySearchVideos, downloadCandidate: pixabayDownloadCandidate, isConfigured: pixabayIsConfigured };
});

const coverrSearchVideos = vi.fn();
const coverrIsConfigured = vi.fn(() => false);

vi.mock("../src/providers/coverr.js", async () => {
  const actual = await vi.importActual<typeof import("../src/providers/coverr.js")>("../src/providers/coverr.js");
  return { ...actual, searchVideos: coverrSearchVideos, isConfigured: coverrIsConfigured };
});

const { runEditTimeline } = await import("../src/workflow/stageHandlers.js");
const { ToolTimeoutError } = await import("../src/providers/invideo.js");
const { writeFixtureMp4 } = await import("../src/fixtures/mp4.fixtures.js");
const { openDb, closeDb } = await import("../src/db/client.js");
const { createEpisode, insertScene, insertAsset, updateScene, getEpisode, getAsset } = await import("../src/db/repo.js");
const { env } = await import("../src/config/env.js");

let db: Database.Database;
let dir: string;

const TIMELINE_URL = "https://invideo.io/@acme/proj/tree/main/seq-1.1";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kym-edit-timeline-test-"));
  db = openDb(dir);
  createProject.mockReset();
  getTimelineClips.mockReset();
  getTimelineAudioClips.mockReset().mockResolvedValue({ isError: true, text: "" });
  getTimelineOverview.mockReset().mockResolvedValue({ isError: false, text: JSON.stringify({ url: TIMELINE_URL, main_timeline_id: "T1" }) });
  getTimelineTracks.mockReset().mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "V2", properties: { name: "B-roll" } }] }) });
  getTimelineAudioTracks.mockReset().mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "A1", properties: { role: "voice_over" } }] }) });
  createTimeline.mockReset().mockResolvedValue({ isError: false, text: "{}" });
  addMedia.mockReset();
  editTimeline.mockReset().mockResolvedValue({ isError: false, text: JSON.stringify({ status: "applied" }) });
  startUpload.mockReset();
  readProject.mockReset().mockResolvedValue({ isError: false, text: JSON.stringify({ pages: [] }) });
  searchStockLibrary.mockReset();
  pixabaySearchVideos.mockReset();
  pixabayDownloadCandidate.mockReset();
  pixabayIsConfigured.mockReset().mockReturnValue(false);
  coverrSearchVideos.mockReset();
  coverrIsConfigured.mockReset().mockReturnValue(false);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
});

afterEach(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

function seedEpisodeWithScene(assetProvider: "invideo_stock" | "pexels" | null) {
  const ep = createEpisode(db, { seedQuery: "test", targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
  const sceneId = insertScene(db, {
    episodeId: ep.id,
    segmentIndex: 0,
    canonicalText: "test scene",
    speechText: "test scene",
    searchTerms: ["ocean"],
  });
  let assetId: string | undefined;
  if (assetProvider) {
    assetId = insertAsset(db, { provider: assetProvider, providerAssetId: assetProvider === "invideo_stock" ? "M1" : "px1", kind: "video" });
    updateScene(db, sceneId, { status: "sourced", asset_id: assetId });
  }
  return { ep, assetId };
}

function writeNarrationFixture(episodeId: string) {
  const audioDir = join(env.DATA_DIR, "episodes", episodeId, "audio");
  mkdirSync(audioDir, { recursive: true });
  writeFileSync(join(audioDir, "take-1.mp3"), Buffer.from("fake-mp3-bytes"));
}

describe("runEditTimeline reconciles real resources before acting", () => {
  it("reuses an existing timeline that already has real video AND audio clips — never calls createTimeline, addMedia, or edit_timeline", async () => {
    const { ep } = seedEpisodeWithScene("invideo_stock");
    getTimelineClips.mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "clip1" }], url: TIMELINE_URL, main_timeline_id: "T1" }) });
    getTimelineAudioClips.mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "a1" }] }) });

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");
    expect(result.blocked).toBe(false);
    expect(createTimeline).not.toHaveBeenCalled();
    expect(addMedia).not.toHaveBeenCalled();
    expect(editTimeline).not.toHaveBeenCalled();
  });

  it("check_timeline's own ok:true is never consulted — an empty timeline is still rebuilt from real clip/audio_clip counts alone", async () => {
    // No check_timeline mock exists at all here; if runEditTimeline ever looked at it instead
    // of real counts, this test would have nothing to assert against and the other
    // assertions below (createTimeline/addMedia actually being called) would fail.
    const { ep, assetId } = seedEpisodeWithScene("invideo_stock");
    writeNarrationFixture(ep.id);
    createProject.mockResolvedValue({ isError: false, text: JSON.stringify({ url: "https://invideo.io/@acme/proj" }) });
    getTimelineClips
      .mockResolvedValueOnce({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) })
      .mockResolvedValueOnce({ isError: false, text: JSON.stringify({ objects: [{ id: "c1" }] }) });
    getTimelineAudioClips
      .mockResolvedValueOnce({ isError: true, text: "" })
      .mockResolvedValueOnce({ isError: false, text: JSON.stringify({ objects: [{ id: "a1" }] }) });
    readProject.mockResolvedValue({
      isError: false,
      text: JSON.stringify({
        pages: [
          {
            threads: [
              { number: 2, sequences: [{ kind: "video", status: "completed", url: "https://invideo.io/@acme/proj/notebook/seq-2.1", name: "Prison Cell" }] },
            ],
          },
        ],
      }),
    });
    addMedia.mockResolvedValue({
      isError: false,
      text: JSON.stringify({ created: [{ id: "m3", kind: "MediaAsset" }], url: "https://invideo.io/@acme/proj/notebook/seq-1.2" }),
    });
    startUpload.mockResolvedValue({ isError: false, text: JSON.stringify({ upload_id: "u1", upload_url: "https://s3.example.com/upload" }) });

    const result = await runEditTimeline(db, ep.id, "9:16", null);

    expect(result.blocked).toBe(false);
    // Reconciliation found the orphaned "Prison Cell" sequence and persisted it on the asset —
    // no fresh addMedia({stock:...}) spend was needed for the video.
    expect(getAsset(db, assetId!)?.invideo_sequence_url).toBe("https://invideo.io/@acme/proj/notebook/seq-2.1");
    // The video clip was placed via edit_timeline's place_media using that sequence url
    // directly, on the real B-roll track, with linked_audio:false (no stock audio).
    expect(editTimeline).toHaveBeenCalledWith(
      TIMELINE_URL,
      "T1",
      expect.arrayContaining([expect.objectContaining({ op: "place_media", asset: "https://invideo.io/@acme/proj/notebook/seq-2.1", track: "V2", linked_audio: false })])
    );
    // Narration was uploaded (start_upload + PUT + add_media with upload_id against the real
    // TIMELINE url, never the bare project url) and placed on the real voice track.
    expect(startUpload).toHaveBeenCalledWith("take-1.mp3", expect.any(Number));
    expect(addMedia).toHaveBeenCalledWith(TIMELINE_URL, expect.objectContaining({ upload_id: "u1" }));
    expect(editTimeline).toHaveBeenCalledWith(TIMELINE_URL, "T1", expect.arrayContaining([expect.objectContaining({ op: "insert_media", asset: "m3", track: "A1" })]));
    expect(getEpisode(db, ep.id)?.timeline_url).toBe("https://invideo.io/@acme/proj");
  });

  it("blocks with no_usable_media when no scene has any real persisted asset (broadened beyond invideo_stock-only)", async () => {
    const { ep } = seedEpisodeWithScene(null);
    getTimelineClips.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) });
    searchStockLibrary.mockResolvedValue({ isError: false, text: JSON.stringify({ items: [] }) }); // backfill finds nothing

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");
    expect(result.blocked).toBe(true);
    expect((result as { reason: string }).reason).toBe("no_usable_media");
    expect(addMedia).not.toHaveBeenCalled();
  });

  it("propagates a real add_media refusal instead of silently treating it as success", async () => {
    const { ep } = seedEpisodeWithScene("invideo_stock");
    getTimelineClips.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) });
    addMedia.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", message: "insufficient credits" }) });

    await expect(runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj")).rejects.toThrow(/add_media rejected/);
    expect(addMedia).toHaveBeenCalledWith(TIMELINE_URL, { stock: "M1" });
  });

  it("a Pexels-sourced scene counts as usable media but is flagged, not placed, when it has no public URL to pass as media_url", async () => {
    const { ep } = seedEpisodeWithScene("pexels");
    getTimelineClips.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) });

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");
    expect(addMedia).not.toHaveBeenCalled();
    expect(editTimeline).not.toHaveBeenCalled();
    expect(result.blocked).toBe(true);
    expect((result as { reason: string }).reason).toBe("no_media_attached");
  });
});

const PIXABAY_REPLACEMENT_CANDIDATE = {
  provider: "pixabay",
  providerAssetId: "px-99",
  sourcePageUrl: "https://pixabay.com/videos/px-99/",
  downloadRef: "https://cdn.pixabay.com/px-99.mp4",
  widthPx: 1920,
  heightPx: 1080,
  durationSeconds: 10,
  license: "Pixabay Content License",
  attribution: "Video by Someone from Pixabay",
};

describe("runEditTimeline handles the confirmed stock_quota_exceeded licensing blocker", () => {
  it("search succeeded earlier, but the stock purchase is refused with stock_quota_exceeded: the purchase is never retried, and a Pixabay replacement is downloaded and imported via the upload flow — never as a new InVideo stock purchase, never via InVideo's own preview URL", async () => {
    const { ep } = seedEpisodeWithScene("invideo_stock");
    writeNarrationFixture(ep.id);
    getTimelineClips
      .mockResolvedValueOnce({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) })
      .mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "c1" }] }) });
    getTimelineAudioClips
      .mockResolvedValueOnce({ isError: true, text: "" })
      .mockResolvedValue({ isError: false, text: JSON.stringify({ objects: [{ id: "a1" }] }) });
    addMedia
      .mockResolvedValueOnce({ isError: true, text: JSON.stringify({ status: "refused", code: "stock_quota_exceeded", message: "The workspace has exhausted its iStock allowance for this billing cycle." }) })
      .mockResolvedValueOnce({
        isError: false,
        text: JSON.stringify({ created: [{ id: "m-replacement", kind: "MediaAsset" }], url: "https://invideo.io/@acme/proj/notebook/seq-1.3" }),
      })
      .mockResolvedValue({
        isError: false,
        text: JSON.stringify({ created: [{ id: "m-narration", kind: "MediaAsset" }], url: "https://invideo.io/@acme/proj/notebook/seq-1.4" }),
      });
    startUpload.mockResolvedValue({ isError: false, text: JSON.stringify({ upload_id: "u-replacement", upload_url: "https://s3.example.com/upload" }) });
    pixabayIsConfigured.mockReturnValue(true);
    pixabaySearchVideos.mockResolvedValue({ kind: "selected", candidate: PIXABAY_REPLACEMENT_CANDIDATE, allCandidates: [PIXABAY_REPLACEMENT_CANDIDATE] });
    pixabayDownloadCandidate.mockImplementation(async (_candidate: unknown, outDir: string, fileBase: string) => {
      const path = join(outDir, `${fileBase}.mp4`);
      writeFixtureMp4(path, 1920, 1080, 10);
      return path;
    });

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");

    expect(result.blocked).toBe(false);
    // The purchase was attempted exactly once — never retried — then Coverr was never even
    // needed because Pixabay already returned a usable candidate.
    expect(pixabaySearchVideos).toHaveBeenCalledTimes(1);
    expect(coverrSearchVideos).not.toHaveBeenCalled();
    // The blocked invideo_stock asset was replaced, not kept.
    const [scene] = (await import("../src/db/repo.js")).listScenes(db, ep.id);
    const replacementAsset = getAsset(db, scene!.asset_id as string);
    expect(replacementAsset?.provider).toBe("pixabay");
    // Imported via the real upload flow (start_upload -> PUT -> add_media with upload_id),
    // never as {stock: ...} and never via a media_url pass-through of InVideo's own preview.
    expect(startUpload).toHaveBeenCalledWith(expect.stringContaining("pixabay"), expect.any(Number));
    expect(addMedia).toHaveBeenNthCalledWith(2, TIMELINE_URL, expect.objectContaining({ upload_id: "u-replacement" }));
    expect(editTimeline).toHaveBeenCalledWith(
      TIMELINE_URL,
      "T1",
      expect.arrayContaining([expect.objectContaining({ op: "place_media", asset: "m-replacement", track: "V2", linked_audio: false })])
    );
  });

  it("when stock_quota_exceeded hits and no external provider is configured, it states the exact missing configuration — never 'no media exists' and never 'upgrade the plan' as the only fix", async () => {
    const { ep } = seedEpisodeWithScene("invideo_stock");
    getTimelineClips.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) });
    addMedia.mockResolvedValueOnce({ isError: true, text: JSON.stringify({ status: "refused", code: "stock_quota_exceeded", message: "quota exceeded" }) });
    // pixabayIsConfigured / coverrIsConfigured default to false in beforeEach — neither key set.

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");
    expect(result.blocked).toBe(true);
    expect((result as { reason: string }).reason).toBe("no_media_attached");
    expect(editTimeline).not.toHaveBeenCalled();

    const events = db.prepare("SELECT message FROM job_events WHERE episode_id = ? ORDER BY created_at ASC").all(ep.id) as { message: string }[];
    const missingConfigEvent = events.find((e) => e.message.includes("no external stock provider is configured"));
    expect(missingConfigEvent?.message).toContain("PIXABAY_API_KEY");
    expect(missingConfigEvent?.message).toContain("COVERR_API_KEY");
    expect(missingConfigEvent?.message).not.toMatch(/only.*upgrad|upgrad.*only/i);
    expect(missingConfigEvent?.message).not.toMatch(/no (alternative )?media exists/i);
  });
});

describe("runEditTimeline's backfill repair never crashes on an MCP timeout", () => {
  it("a scene stuck in the legacy 'sourced but no asset_id' state whose backfill search times out is left unresolved, not crashed — the episode is correctly blocked rather than silently treated as done", async () => {
    const ep = createEpisode(db, { seedQuery: "test", targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
    const sceneId = insertScene(db, { episodeId: ep.id, segmentIndex: 0, canonicalText: "combat medic in the field", speechText: "combat medic in the field", searchTerms: ["combat medic"] });
    updateScene(db, sceneId, { status: "sourced" }); // the legacy bug state backfill exists to repair
    createProject.mockResolvedValue({ isError: false, text: JSON.stringify({ url: "https://invideo.io/@acme/proj" }) });
    getTimelineClips.mockResolvedValue({ isError: true, text: JSON.stringify({ status: "refused", code: "no_timeline" }) });
    searchStockLibrary.mockRejectedValue(new ToolTimeoutError("search_library", 25041, 25000, 3, 3, sceneId));

    const result = await runEditTimeline(db, ep.id, "9:16", "https://invideo.io/@acme/proj");

    expect(result.blocked).toBe(true);
    expect((result as { reason: string }).reason).toBe("no_usable_media");
    expect(createTimeline).not.toHaveBeenCalled();

    const events = db.prepare("SELECT message FROM job_events WHERE episode_id = ? ORDER BY created_at ASC").all(ep.id) as { message: string }[];
    const timeoutEvent = events.find((e) => e.message.includes("backfill search failed"));
    expect(timeoutEvent?.message).toContain("search_library");
    expect(timeoutEvent?.message).toContain("25041ms");
    expect(timeoutEvent?.message).toContain("25000ms");
  });
});
