import { expect, it, vi, describe, afterAll } from "vitest";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ffmpeg, probeMedia } from "../src/util/ffmpeg.js";

const gemini = vi.hoisted(() => ({ isConfigured: () => true, reviewImages: vi.fn(), estimateResearchCost: () => ({ model: "m", estimatedUsd: 0.001, pricingSource: "s", pricingUnit: "u" }) }));
vi.mock("../src/providers/gemini.js", () => gemini);
const { createDb } = await import("../src/db/client.js");
const { createEpisode, insertAsset, insertScene, listScenes, updateScene } = await import("../src/db/repo.js");
const { fullDescription, makeKit, readKit, redrawThumbnail, withinLimits } = await import("../src/workflow/publish.js");
const { layoutHeadline, thumbnailAss } = await import("../src/workflow/thumbnail.js");
const { env } = await import("../src/config/env.js");
const db = createDb(":memory:");
afterAll(() => db.close());

describe("the publishing kit", () => {
  it("draws thumbnails in the video's own shape from its own pictures, and redraws for free", async () => {
    const ep = createEpisode(db, { seedQuery: "بون ليم", targetSeconds: 15, aspectRatio: "9:16", shortsCount: 0 });
    const dir = join(env.DATA_DIR, "publish-src");
    mkdirSync(dir, { recursive: true });
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=640x360:d=2", "-pix_fmt", "yuv420p", join(dir, "v.mp4")]);
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=1200x300:d=1", "-frames:v", "1", join(dir, "wide.jpg")]);
    for (const [i, [kind, file, creator]] of ([["video", "v.mp4", "Clip via Coverr"], ["image", "wide.jpg", "Photo by A, CC BY 2.0"]] as const).entries()) {
      insertScene(db, { episodeId: ep.id, segmentIndex: i, canonicalText: "سطر", speechText: "سطر" });
      const provider = kind === "image" ? "wikimedia" : "coverr";
      updateScene(db, listScenes(db, ep.id)[i]!.id, { asset_id: insertAsset(db, { provider, providerAssetId: String(i), kind, localPath: join(dir, file), creator }) });
    }
    const idea = (picture: number) => ({ picture, headline: "133 يوم لوحدك", highlight: "لوحدك", position: "bottom" });
    gemini.reviewImages.mockResolvedValue({ data: { titles: ["عاش 133 يوم في المحيط"], description: "قصة", hashtags: ["كان يا مكان", "#shorts"], tags: ["بون ليم"], thumbnails: [idea(1), idea(3), idea(99)] } });

    const kit = await makeKit(db, ep.id);
    expect(kit.pictures).toHaveLength(3); // two moments of the clip, and the photo
    for (const n of [1, 2, 3]) expect(await probeMedia(join(env.DATA_DIR, "exports", `${ep.id}-thumbnail-${n}.jpg`))).toMatchObject({ widthPx: 1080, heightPx: 1920 });

    await redrawThumbnail(db, ep.id, 0, { headline: "نجا إزاي؟", nextPicture: true });
    expect(readKit(ep.id)!.thumbnails[0]).toMatchObject({ headline: "نجا إزاي؟", picture: 1 });
    expect(gemini.reviewImages).toHaveBeenCalledTimes(1);

    updateScene(db, listScenes(db, ep.id)[1]!.id, { asset_id: null }); // the photo left the video but is still on a thumbnail
    expect(fullDescription(db, ep.id, readKit(ep.id)!)).toMatch(/^قصة\n\n[\s\S]*Photo by A, CC BY 2\.0[\s\S]*\n\n#كان_يا_مكان #shorts$/);
    expect(existsSync(join(env.DATA_DIR, "exports", `${ep.id}-thumbnail-1.jpg`))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  it("stays inside YouTube's limits", () => {
    const out = withinLimits({ titles: ["كلمة ".repeat(40), "a <b>"], tags: Array.from({ length: 60 }, (_, i) => `tag number ${i}`), hashtags: ["a", "b", "c", "d", "e", "f"] });
    expect(out.titles[0]!.length).toBeLessThanOrEqual(100);
    expect(out.titles[1]).toBe("a b");
    expect(out.tags.map((t) => `"${t}"`).join(",").length).toBeLessThanOrEqual(500);
    expect(out.hashtags).toHaveLength(5);
  });

  it("splits the headline evenly and never changes color inside an Arabic line", () => {
    expect(layoutHeadline("133 يوم بين الموت والحياة", "9:16").lines.map((l) => l.join(" "))).toEqual(["133 يوم بين", "الموت والحياة"]);
    const dialogue = thumbnailAss({ headline: "لوحدك في المحيط؟", highlight: "المحيط", position: "top" }, "9:16").split("Dialogue")[1]!;
    for (const line of dialogue.split("\\N")) expect(line.match(/\{\\c/g)).toHaveLength(1);
    expect(dialogue).toContain("00D7FF");
  });
});
