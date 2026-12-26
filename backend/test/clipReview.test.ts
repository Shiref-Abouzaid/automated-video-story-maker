import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Database from "better-sqlite3";
import { ffmpeg } from "../src/util/ffmpeg.js";

const estimate = { model: "m", estimatedUsd: 0.001, pricingSource: "s", pricingUnit: "u" };
const gemini = vi.hoisted(() => ({ isConfigured: () => true, estimateResearchCost: vi.fn(), reviewImages: vi.fn(), extractStructured: vi.fn() }));
vi.mock("../src/providers/gemini.js", () => gemini);
const coverr = vi.hoisted(() => ({ isConfigured: () => true, searchVideos: vi.fn(), searchSeen: () => [], downloadCandidate: vi.fn() }));
vi.mock("../src/providers/coverr.js", () => coverr);

const { createDb } = await import("../src/db/client.js");
const { createEpisode, getAsset, insertScene, listScenes } = await import("../src/db/repo.js");
const { runAssets, swapClip } = await import("../src/workflow/assets.js");
const { searchImages } = await import("../src/providers/wikimedia.js");

const page = (id: number, license: string, mime = "image/jpeg", width = 770) => ({
  pageid: id, index: id, title: `File:Photo ${id}.jpg`,
  imageinfo: [{ thumburl: `https://up/${id}.jpg`, url: "u", width, height: 720, mime, descriptionurl: `https://commons/${id}`, extmetadata: { LicenseShortName: { value: license }, Artist: { value: "<a href='x'>US&amp;Army</a>" } } }],
});
let pages: object[] = [];
let db: Database.Database;

beforeEach(() => {
  db = createDb(":memory:");
  pages = [];
  for (const f of [gemini.reviewImages, gemini.extractStructured, coverr.searchVideos, coverr.downloadCandidate]) f.mockReset();
  gemini.estimateResearchCost.mockReturnValue(estimate);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).includes("api.php") ? Response.json({ query: { pages: Object.fromEntries(pages.map((p, i) => [i, p])) } }) : new Response(photo, { headers: { "content-type": "image/jpeg" } })
  );
  coverr.searchVideos.mockImplementation(async (_d: unknown, q: string) => {
    const all = [1, 2].map((n) => ({ provider: "coverr", providerAssetId: `${q}-${n}`, title: `${q} ${n}`, previewUrl: `https://cdn/${n}.jpg`, downloadRef: "x", widthPx: 1920, heightPx: 1080, durationSeconds: 9, license: "l" }));
    return { kind: "selected", candidate: all[0], allCandidates: all };
  });
  coverr.downloadCandidate.mockImplementation(async (_d: unknown, _c: unknown, _q: string, dir: string, name: string) => {
    mkdirSync(dir, { recursive: true });
    const to = join(dir, `${name}.mp4`);
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:d=1", "-pix_fmt", "yuv420p", to]);
    return to;
  });
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const dir = join(process.env.DATA_DIR!, "review");
mkdirSync(dir, { recursive: true });
await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=600x500:d=1", "-frames:v", "1", join(dir, "p.jpg")]);
const photo = (await import("node:fs")).readFileSync(join(dir, "p.jpg"));
writeFileSync(join(dir, "ok"), "");

function episode(archiveQuery: string) {
  const ep = createEpisode(db, { seedQuery: "Desmond Doss", targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
  insertScene(db, { episodeId: ep.id, segmentIndex: 0, canonicalText: "بتنزل الجرحى بالحبل", speechText: "x", visualIntent: "a medic lowers a man", searchTerms: ["thick rope"], archiveQuery });
  return ep.id;
}
const score = (...scores: number[]) => ({ data: { scores: scores.map((s, i) => ({ number: i + 1, score: s })) } });
const chosen = (id: string) => getAsset(db, listScenes(db, id)[0]!.asset_id!)!;

describe("Gemini looks before a clip is used", () => {
  it("takes the real photo over better-ranked stock, and steps through judged runners-up for free", async () => {
    pages = [page(1, "Public domain")];
    gemini.reviewImages.mockResolvedValue(score(9, 1, 7));
    const id = episode("Desmond Doss");
    expect((await runAssets(db, id, "9:16")).missing).toEqual([]);
    expect(chosen(id)).toMatchObject({ provider: "wikimedia", kind: "image" });

    expect(await swapClip(db, id, listScenes(db, id)[0]!.id, "9:16")).toEqual({ ok: true });
    expect(chosen(id).provider_asset_id).toBe("thick rope-2"); // the 7, never the 1
    expect(gemini.reviewImages).toHaveBeenCalledTimes(1);
  });

  it("searches again with new words when nothing fits, and settles for the closest without stopping", async () => {
    gemini.reviewImages.mockResolvedValueOnce(score(1, 2)).mockResolvedValueOnce(score(4, 3));
    gemini.extractStructured.mockResolvedValue({ data: { searches: ["stormy cliff"] } });
    const id = episode("");
    expect((await runAssets(db, id, "9:16")).missing).toEqual([]);
    expect(chosen(id).provider_asset_id).toBe("stormy cliff-1");
    expect(listScenes(db, id)[0]!.flag_reason).toContain("الأقرب");
  });

  it("keeps the owner's clip when everything a search finds is plainly wrong", async () => {
    gemini.reviewImages.mockResolvedValueOnce(score(8, 1)).mockResolvedValue(score(1, 2));
    const id = episode("");
    await runAssets(db, id, "9:16");
    const kept = chosen(id).id;
    expect((await swapClip(db, id, listScenes(db, id)[0]!.id, "9:16", "ship")).ok).toBe(false);
    expect(chosen(id).id).toBe(kept);
  });

  it("still delivers a clip when the review itself fails", async () => {
    gemini.reviewImages.mockRejectedValue(new Error("503"));
    gemini.extractStructured.mockRejectedValue(new Error("503"));
    const id = episode("");
    expect((await runAssets(db, id, "9:16")).missing).toEqual([]);
  });
});

describe("Wikimedia Commons", () => {
  it("retries when Commons is busy, and never remembers that as an empty result", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 2_000 });
    const busy = { error: { code: "cirrussearch-too-busy-error", info: "busy" } };
    const answers = Array(6).fill(busy);
    vi.mocked(fetch).mockImplementation(async () => Response.json(answers.shift() ?? { query: { pages: { a: page(1, "CC0") } } }));
    expect(await searchImages(db, "sea")).toEqual({ kind: "integration_error", message: "cirrussearch-too-busy-error", retryable: true });
    expect((await searchImages(db, "sea")).kind).toBe("selected");
    vi.useRealTimers();
  });

  it("offers only licenses that allow this use, with a clean credit line", async () => {
    pages = [page(1, "Public domain"), page(2, "CC BY-SA 4.0"), page(3, "CC BY 2.0"), page(4, "CC BY-NC 2.0"), page(5, "CC0"), page(6, "Public domain", "image/tiff"), page(7, "Public domain", "image/jpeg", 200), page(8, "")];
    const found = await searchImages(db, "Desmond Doss");
    if (found.kind !== "selected") throw new Error(found.kind);
    expect(found.allCandidates.map((c) => c.providerAssetId)).toEqual(["1", "3", "5"]);
    expect(found.candidate.attribution).toBe('"Photo 1" by US&Army, Public domain, via Wikimedia Commons');
  });
});
