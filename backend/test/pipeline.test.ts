import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { ffmpeg, probeMedia } from "../src/util/ffmpeg.js";
import type { StockSearchOutcome, UnifiedStockCandidate } from "../src/providers/stockTypes.js";

// Only the network is faked: the clips are real files and FFmpeg really assembles them.
const pixabay = vi.hoisted(() => ({ isConfigured: vi.fn(), searchVideos: vi.fn(), downloadCandidate: vi.fn(), checkConnection: vi.fn() }));
const coverr = vi.hoisted(() => ({ searchSeen: vi.fn(), isConfigured: vi.fn(), searchVideos: vi.fn(), downloadCandidate: vi.fn(), checkConnection: vi.fn() }));
const wikimedia = vi.hoisted(() => ({ searchImages: vi.fn(), downloadCandidate: vi.fn(), fetchPreview: vi.fn() }));
vi.mock("../src/providers/wikimedia.js", () => wikimedia);
vi.mock("../src/providers/pixabay.js", () => pixabay);
vi.mock("../src/providers/coverr.js", () => coverr);

const elevenlabs = await import("../src/providers/elevenlabs.js");
const { env } = await import("../src/config/env.js");
const { openDb, closeDb, getDb } = await import("../src/db/client.js");
const { createEpisode, createProviderRequest, getEpisode, listScenes, updateEpisode } = await import("../src/db/repo.js");
const { buildApp } = await import("../src/app.js");
const { initRunner, recoverOnStartup } = await import("../src/workflow/runner.js");
const { rankCandidates } = await import("../src/workflow/assets.js");
const { shortWindows } = await import("../src/workflow/render.js");

let app: FastifyInstance;
let dir: string;
let clip: string;
const speak = vi.spyOn(elevenlabs, "generateSpeechWithTiming");

const hit = (provider: string, id: string): UnifiedStockCandidate => ({
  provider, providerAssetId: id, downloadRef: `https://cdn/${id}.mp4`, widthPx: 640, heightPx: 360, durationSeconds: 2, license: "test", attribution: `Video by ${id}`,
});
const found = (provider: string, query: string): StockSearchOutcome => {
  const all = [1, 2, 3, 4, 5, 6].map((n) => hit(provider, `${query.replace(/\W/g, "-")}-${n}`));
  return { kind: "selected", candidate: all[0]!, allCandidates: all };
};
const save = async (c: UnifiedStockCandidate, outDir: string, name: string) => {
  mkdirSync(outDir, { recursive: true });
  const to = join(outDir, `${name}.mp4`);
  writeFileSync(to, readFileSync(clip));
  return to;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "kym-pipeline-"));
  clip = join(dir, "clip.mp4");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=25:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip]);
  initRunner(openDb(dir));
  app = await buildApp(env.DATA_DIR);
});
afterAll(async () => {
  await app.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  speak.mockClear();
  for (const p of [pixabay, coverr]) for (const f of Object.values(p)) f.mockReset();
  wikimedia.searchImages.mockReset().mockResolvedValue({ kind: "zero_results" });
  wikimedia.downloadCandidate.mockReset().mockImplementation(async (_c: unknown, outDir: string, name: string) => {
    mkdirSync(outDir, { recursive: true });
    const to = join(outDir, `${name}.jpg`);
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=770x748:d=1", "-frames:v", "1", to]);
    return to;
  });
  pixabay.isConfigured.mockReturnValue(true);
  coverr.isConfigured.mockReturnValue(true);
  coverr.searchSeen.mockReturnValue([]);
  pixabay.searchVideos.mockImplementation(async (_db: unknown, q: string) => found("pixabay", q));
  coverr.searchVideos.mockImplementation(async (_db: unknown, q: string) => found("coverr", q));
  pixabay.downloadCandidate.mockImplementation(save);
  coverr.downloadCandidate.mockImplementation((_db: unknown, c: UnifiedStockCandidate, _q: string, o: string, n: string) => save(c, o, n));
});

async function settle(id: string) {
  for (let i = 0; i < 400; i++) {
    const ep = getEpisode(getDb(), id)!;
    if (ep.status !== "active" || ep.stage === "AWAITING_SCRIPT_APPROVAL") return ep;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("episode never settled");
}

const SCRIPT = {
  title: "t",
  segments: [
    { canonicalText: "إنت صحيت في زنزانة ضلمة ومش عارف الوقت.", visualIntent: "prison cell", searchTerms: ["prison cell"] },
    { canonicalText: "بتسمع صوت البحر برة الشباك الصغير.", visualIntent: "dark ocean", searchTerms: ["dark ocean"] },
    { canonicalText: "وبتقرر إنك هتهرب الليلة دي!", visualIntent: "running man", searchTerms: ["running man"] },
  ],
};

async function start(aspectRatio: "16:9" | "9:16", shortsCount = 0) {
  const created = await app.inject({ method: "POST", url: "/api/episodes", payload: { seedQuery: "x", targetDurationSeconds: 15, aspectRatio, shortsCount } });
  const id = created.json().id as string;
  await settle(id);
  await app.inject({ method: "PATCH", url: `/api/episodes/${id}/script`, payload: SCRIPT });
  return id;
}
const approve = (id: string) => app.inject({ method: "POST", url: `/api/episodes/${id}/approve` });
const exported = (id: string, name: string) => join(env.DATA_DIR, "exports", `${id}-${name}.mp4`);

describe("from approval to a finished video", () => {
  for (const [aspect, w, h] of [["9:16", 1080, 1920], ["16:9", 1920, 1080]] as const) {
    it(`${aspect}: builds a real playable file at the right size, as long as the narration`, async () => {
      const id = await start(aspect);
      expect(speak).not.toHaveBeenCalled(); // nothing is spoken before approval
      await approve(id);
      const ep = await settle(id);
      expect(ep.error_json).toBeNull();
      expect(ep.status).toBe("ready");
      const info = await probeMedia(exported(id, aspect.replace(":", "x")));
      const voice = await probeMedia(join(env.DATA_DIR, "episodes", id, "audio", "take-1.fixture.wav"));
      expect([info.widthPx, info.heightPx, info.hasAudio]).toEqual([w, h, true]);
      expect(Math.abs(info.durationSeconds - voice.durationSeconds - 0.4)).toBeLessThan(0.1);
      expect(readFileSync(exported(id, aspect.replace(":", "x")).replace(".mp4", ".srt"), "utf8")).toContain("زنزانة");
      const files = (await app.inject({ url: `/api/episodes/${id}/files` })).json() as { url: string }[];
      const video = await app.inject({ url: files.find((f) => f.url.startsWith("/exports/") && f.url.includes(".mp4"))!.url });
      expect(video.statusCode).toBe(200);
    });
  }

  it("also cuts vertical shorts out of a landscape episode without new voice", async () => {
    const id = await start("16:9", 2);
    await approve(id);
    expect((await settle(id)).status).toBe("ready");
    expect(speak).toHaveBeenCalledTimes(1);
    const info = await probeMedia(exported(id, "short-1"));
    expect([info.widthPx, info.heightPx]).toEqual([1080, 1920]);
  });
});

describe("when something goes wrong", () => {
  it("keeps the voice and the clips it already has, and only fetches the missing one on resume", async () => {
    pixabay.searchVideos.mockImplementation(async (_db: unknown, q: string) => (/ocean/.test(q) ? { kind: "zero_results" } : found("pixabay", q)));
    coverr.searchVideos.mockResolvedValue({ kind: "zero_results" });
    const id = await start("9:16");
    await approve(id);
    const paused = await settle(id);
    expect([paused.stage, paused.status]).toEqual(["ASSETS", "paused_review"]);
    expect(paused.error_json).toContain("مشهد 2");
    const before = listScenes(getDb(), id);
    expect(before.map((s) => s.status)).toEqual(["sourced", "flagged", "sourced"]);

    coverr.searchVideos.mockImplementation(async (_db: unknown, q: string) => found("coverr", q));
    pixabay.downloadCandidate.mockClear();
    await app.inject({ method: "POST", url: `/api/episodes/${id}/resume` });
    expect((await settle(id)).status).toBe("ready");
    const after = listScenes(getDb(), id);
    expect([after[0]!.asset_id, after[2]!.asset_id]).toEqual([before[0]!.asset_id, before[2]!.asset_id]);
    expect(pixabay.downloadCandidate).not.toHaveBeenCalled();
    expect(coverr.downloadCandidate).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("a rejected Pixabay key is reported once and dropped, and Coverr does the whole episode", async () => {
    pixabay.searchVideos.mockResolvedValue({ kind: "integration_error", message: "HTTP 400: invalid key", retryable: false });
    const id = await start("9:16");
    await approve(id);
    expect((await settle(id)).status).toBe("ready");
    expect(pixabay.searchVideos.mock.calls.length).toBeLessThanOrEqual(3); // at most once per scene judged at the same time
    const log = getDb().prepare("SELECT message FROM job_events WHERE episode_id = ?").all(id) as { message: string }[];
    expect(log.filter((e) => e.message.includes("invalid key"))).toHaveLength(1);
  });

  it("falls to the next clip when a download is broken", async () => {
    pixabay.downloadCandidate.mockImplementationOnce(async (_c: unknown, outDir: string, name: string) => {
      mkdirSync(outDir, { recursive: true });
      const to = join(outDir, `${name}.mp4`);
      writeFileSync(to, "<html>not a video</html>");
      return to;
    });
    const id = await start("9:16");
    await approve(id);
    expect((await settle(id)).status).toBe("ready");
  });
});

describe("changing one clip after the video is made", () => {
  const clipId = (assetId: string | null) => (getDb().prepare("SELECT provider_asset_id AS p FROM assets WHERE id = ?").get(assetId) as { p: string }).p;
  const outdated = async (id: string) => (await app.inject({ url: `/api/episodes/${id}` })).json().video_outdated as boolean;

  it("swaps in place as often as asked, and rebuilds only when told to", async () => {
    const id = await start("9:16");
    await approve(id);
    await settle(id);
    expect(await outdated(id)).toBe(false);
    const made = statSync(exported(id, "9x16")).mtimeMs;
    const before = listScenes(getDb(), id);
    const url = `/api/episodes/${id}/scenes/${before[1]!.id}/replace`;

    expect((await app.inject({ method: "POST", url, payload: { query: "سجن" } })).statusCode).toBe(400);
    const seen = new Set([clipId(before[1]!.asset_id)]);
    for (let n = 0; n < 3; n++) {
      expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(200);
      seen.add(clipId(listScenes(getDb(), id)[1]!.asset_id));
    }
    expect(seen.size).toBe(4); // never shows the same clip twice
    await app.inject({ method: "POST", url, payload: { query: "stormy sea" } });
    const after = listScenes(getDb(), id);
    expect(clipId(after[1]!.asset_id)).toContain("stormy-sea");
    expect([after[0]!.asset_id, after[2]!.asset_id]).toEqual([before[0]!.asset_id, before[2]!.asset_id]);
    expect(getEpisode(getDb(), id)!.status).toBe("ready");
    expect(statSync(exported(id, "9x16")).mtimeMs).toBe(made);
    expect(await outdated(id)).toBe(true);

    expect((await app.inject({ method: "POST", url: `/api/episodes/${id}/render` })).statusCode).toBe(202);
    expect((await settle(id)).status).toBe("ready");
    expect(statSync(exported(id, "9x16")).mtimeMs).toBeGreaterThan(made);
    expect(await outdated(id)).toBe(false);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("keeps the current clip when nothing else is found", async () => {
    const id = await start("9:16");
    await approve(id);
    await settle(id);
    const scene = listScenes(getDb(), id)[0]!;
    pixabay.searchVideos.mockResolvedValue({ kind: "zero_results" });
    coverr.searchVideos.mockResolvedValue({ kind: "zero_results" });
    const res = await app.inject({ method: "POST", url: `/api/episodes/${id}/scenes/${scene.id}/replace`, payload: { query: "nothing here" } });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain("كلمة بحث مختلفة");
    coverr.searchVideos.mockResolvedValue({ kind: "rate_limited" });
    const limited = await app.inject({ method: "POST", url: `/api/episodes/${id}/scenes/${scene.id}/replace`, payload: { query: "sea" } });
    expect(limited.json().message).toContain("coverr: وصل لحد البحث المجاني");
    expect(listScenes(getDb(), id)[0]!.asset_id).toBe(scene.asset_id);
    expect(await outdated(id)).toBe(false);
  });

  it("accepts an archive photo and renders it moving, full length", async () => {
    const id = await start("9:16");
    await approve(id);
    await settle(id);
    const photo = { ...hit("wikimedia", "77"), kind: "image", durationSeconds: 86_400 };
    wikimedia.searchImages.mockResolvedValue({ kind: "selected", candidate: photo, allCandidates: [photo] });
    const scene = listScenes(getDb(), id)[0]!;
    const before = await probeMedia(exported(id, "9x16"));
    expect((await app.inject({ method: "POST", url: `/api/episodes/${id}/scenes/${scene.id}/replace`, payload: { query: "Desmond Doss" } })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: `/api/episodes/${id}/render` });
    expect((await settle(id)).error_json).toBeNull();
    const info = await probeMedia(exported(id, "9x16"));
    expect([info.widthPx, info.heightPx]).toEqual([1080, 1920]);
    expect(info.durationSeconds).toBeCloseTo(before.durationSeconds, 1);
    expect((await app.inject({ url: `/api/episodes/${id}/credits` })).json().text).toContain("Video by 77");
  });
});

describe("editing the story before it is made", () => {
  it("speaks the edited lines, keeps pictures planned for untouched ones, and refuses a broken rule", async () => {
    const id = await start("9:16");
    const lines = [SCRIPT.segments[0]!.canonicalText, "بتحفر الحيطة بمعلقة صغيرة كل ليلة."];
    const patch = (texts: string[]) => app.inject({ method: "PATCH", url: `/api/episodes/${id}/script`, payload: { segments: texts.map((canonicalText) => ({ canonicalText })) } });
    await patch([...lines, "وده كان سنة 1962."]);
    const refused = await approve(id);
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toContain("1962");
    expect(getEpisode(getDb(), id)!.stage).toBe("AWAITING_SCRIPT_APPROVAL");

    await patch(lines);
    await approve(id);
    await settle(id);
    expect(speak.mock.lastCall![0]).toBe(lines.join(" "));
    const scenes = listScenes(getDb(), id);
    expect(scenes.map((s) => s.canonical_text)).toEqual(lines);
    expect(scenes[0]!.visual_intent).toBe("prison cell");
    expect(scenes[1]!.visual_intent).toBeNull(); // planned by Gemini when a key is set
  });
});

describe("deleting a story", () => {
  const remove = (id: string) => app.inject({ method: "DELETE", url: `/api/episodes/${id}` });

  it("removes its rows and files, and nothing of any other story", async () => {
    const [gone, kept] = [await start("9:16"), await start("9:16")];
    for (const id of [gone, kept]) {
      await approve(id);
      await settle(id);
    }
    await vi.waitFor(async () => expect((await remove(gone)).statusCode).toBe(204));
    expect(getEpisode(getDb(), gone)).toBeUndefined();
    expect(existsSync(join(env.DATA_DIR, "episodes", gone))).toBe(false);
    expect(readdirSync(join(env.DATA_DIR, "exports")).filter((f) => f.startsWith(gone))).toEqual([]);
    for (const table of ["scenes", "checkpoints", "job_events", "provider_requests"]) {
      expect(getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE episode_id = ?`).get(gone)).toEqual({ n: 0 });
    }
    expect(existsSync(exported(kept, "9x16"))).toBe(true);
    expect(listScenes(getDb(), kept)).toHaveLength(3);
    expect((await remove(gone)).statusCode).toBe(404);
  });

  it("deletes one that only waits for approval", async () => {
    expect((await remove(await start("9:16"))).statusCode).toBe(204);
  });

  it("deletes a stuck story, lets the next one run, and leaves no files if the stuck work wakes up", async () => {
    const stuck = await start("9:16");
    let wake = () => {};
    const asleep = new Promise<void>((r) => (wake = r));
    pixabay.downloadCandidate.mockImplementationOnce(async (c: UnifiedStockCandidate, outDir: string, name: string) => {
      await asleep;
      return save(c, outDir, name);
    });
    await approve(stuck);
    await vi.waitFor(() => expect(pixabay.downloadCandidate).toHaveBeenCalled(), 10_000);

    expect((await remove(stuck)).statusCode).toBe(204);
    expect(getEpisode(getDb(), stuck)).toBeUndefined();
    const next = await start("9:16");
    await approve(next);
    expect((await settle(next)).status).toBe("ready");

    wake();
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(join(env.DATA_DIR, "episodes", stuck))).toBe(false);
    expect(getEpisode(getDb(), stuck)).toBeUndefined();
  });

  it("stops the assembly when deleted in the middle of it", async () => {
    const id = await start("9:16");
    await approve(id);
    await vi.waitFor(() => expect(getEpisode(getDb(), id)!.stage).toBe("EDIT"), { timeout: 20_000, interval: 5 });
    expect((await remove(id)).statusCode).toBe(204);
    await new Promise((r) => setTimeout(r, 2000));
    expect(existsSync(join(env.DATA_DIR, "episodes", id))).toBe(false);
    expect(readdirSync(join(env.DATA_DIR, "exports")).filter((f) => f.startsWith(id))).toEqual([]);
  });
});

describe("recording the voice again", () => {
  it("makes a new take, keeps the old file and every chosen clip", async () => {
    const id = await start("9:16");
    expect((await app.inject({ method: "POST", url: `/api/episodes/${id}/regenerate-voice` })).statusCode).toBe(409); // not approved yet
    await approve(id);
    await settle(id);
    const before = listScenes(getDb(), id).map((s) => s.asset_id);
    pixabay.searchVideos.mockClear();
    expect((await app.inject({ method: "POST", url: `/api/episodes/${id}/regenerate-voice` })).statusCode).toBe(202);
    expect((await settle(id)).status).toBe("ready");
    expect(speak).toHaveBeenCalledTimes(2);
    expect(listScenes(getDb(), id).map((s) => s.asset_id)).toEqual(before);
    expect(pixabay.searchVideos).not.toHaveBeenCalled();
    const audio = readdirSync(join(env.DATA_DIR, "episodes", id, "audio"));
    expect(audio.filter((f) => f.endsWith(".wav"))).toHaveLength(2);
  });
});

describe("rules that hold on their own", () => {
  it("creation still requires both size and length", async () => {
    for (const payload of [{ seedQuery: "a", targetDurationSeconds: 15 }, { seedQuery: "a", aspectRatio: "9:16" }]) {
      expect((await app.inject({ method: "POST", url: "/api/episodes", payload })).statusCode).toBe(400);
    }
  });

  it("never offers a used or rejected clip, and prefers the right shape and length", () => {
    const wide = { ...hit("pixabay", "wide"), durationSeconds: 20 };
    const tall = { ...hit("pixabay", "tall"), widthPx: 1080, heightPx: 1920, durationSeconds: 20 };
    expect(rankCandidates([wide, tall], "9:16", 5, new Set())[0]!.providerAssetId).toBe("tall");
    expect(rankCandidates([wide, tall], "16:9", 5, new Set())[0]!.providerAssetId).toBe("wide");
    expect(rankCandidates([wide, tall], "9:16", 5, new Set(["pixabay:tall"])).map((c) => c.providerAssetId)).toEqual(["wide"]);
  });

  it("splits shorts on scene edges, under a minute, without overlap", () => {
    const starts = Array.from({ length: 60 }, (_, i) => i * 5000);
    const windows = shortWindows(starts, 300_000, 3);
    expect(windows).toHaveLength(3);
    for (const [i, w] of windows.entries()) {
      expect((starts[w.to] ?? 300_000) - starts[w.from]!).toBeLessThanOrEqual(60_000);
      if (i > 0) expect(w.from).toBeGreaterThanOrEqual(windows[i - 1]!.to);
    }
  });

  it("after a restart, holds an interrupted voice request instead of paying twice", () => {
    const db = getDb();
    const cut = createEpisode(db, { targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
    updateEpisode(db, cut.id, { stage: "VOICE" });
    createProviderRequest(db, { episodeId: cut.id, provider: "elevenlabs", operation: "convertWithTimestamps" });
    const { resumed, held } = recoverOnStartup(db);
    expect(held).toEqual([cut.id]);
    expect(resumed).not.toContain(cut.id);
    expect(getEpisode(db, cut.id)!.status).toBe("paused_review");
    expect(existsSync(join(env.DATA_DIR, "episodes", cut.id))).toBe(false);
  });
});
