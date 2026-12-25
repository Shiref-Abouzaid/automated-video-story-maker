import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

let db: Database.Database;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "kym-pixabay-test-"));
  db = (await import("../src/db/client.js")).createDb(join(dir, "test.db"));
  vi.stubEnv("PIXABAY_API_KEY", "test-key");
  vi.resetModules();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("pixabay adapter — real request construction", () => {
  it("is not_configured with no key, without calling fetch", async () => {
    vi.stubEnv("PIXABAY_API_KEY", "");
    vi.resetModules();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const pixabay = await import("../src/providers/pixabay.js");
    const outcome = await pixabay.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "not_configured" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends key, q, video_type and per_page as documented, never image-only params", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ total: 0, totalHits: 0, hits: [] }), { status: 200 })
    );
    const pixabay = await import("../src/providers/pixabay.js");
    await pixabay.searchVideos(db, "fishing boat at sea");
    const calledUrl = new URL(String(fetchSpy.mock.calls[0]![0]));
    expect(calledUrl.pathname).toBe("/api/videos/");
    expect(calledUrl.searchParams.get("key")).toBe("test-key");
    expect(calledUrl.searchParams.get("q")).toBe("fishing boat at sea");
    expect(calledUrl.searchParams.get("video_type")).toBe("film");
    expect(calledUrl.searchParams.has("image_type")).toBe(false);
    expect(calledUrl.searchParams.has("colors")).toBe(false);
  });

  it("asks for no minimum size, and takes the smallest file that still fills the frame", async () => {
    const r = (width: number, height: number) => ({ url: `https://cdn/${width}.mp4`, width, height, size: 1 });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({ total: 1, totalHits: 1, hits: [{ id: 1, pageURL: "p", tags: "", duration: 9, user: "u", videos: { large: r(3840, 2160), medium: r(1920, 1080), small: r(1280, 720) } }] })
    );
    const pixabay = await import("../src/providers/pixabay.js");
    const pick = async (w: number, h: number) => {
      const o = await pixabay.searchVideos(db, "ocean", w, h);
      return o.kind === "selected" ? o.candidate.widthPx : undefined;
    };
    expect(await pick(1920, 1080)).toBe(1920);
    expect(await pick(1080, 1920)).toBe(3840); // cropping a vertical frame out of 1080p would blur it
    expect(new URL(String(fetchSpy.mock.calls[0]![0])).searchParams.has("min_height")).toBe(false);
  });

  it("picks the best available rendition by real area, never assuming 'large' exists", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          total: 1,
          totalHits: 1,
          hits: [
            {
              id: 42,
              pageURL: "https://pixabay.com/videos/42/",
              tags: "ocean, waves",
              duration: 12,
              user: "someone",
              videos: {
                // no "large" key at all — only tiny/small present for this clip
                tiny: { url: "https://cdn/tiny.mp4", width: 640, height: 360, size: 1 },
                small: { url: "https://cdn/small.mp4", width: 960, height: 540, size: 2 },
              },
            },
          ],
        }),
        { status: 200 }
      )
    );
    const pixabay = await import("../src/providers/pixabay.js");
    const outcome = await pixabay.searchVideos(db, "ocean");
    expect(outcome.kind).toBe("selected");
    if (outcome.kind === "selected") {
      expect(outcome.candidate.downloadRef).toBe("https://cdn/small.mp4"); // larger area than tiny
      expect(outcome.candidate.widthPx).toBe(960);
    }
  });

  it("classifies a 403 as integration_error, never as zero results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("invalid key", { status: 403 }));
    const pixabay = await import("../src/providers/pixabay.js");
    const outcome = await pixabay.searchVideos(db, "ocean");
    expect(outcome.kind).toBe("integration_error");
  });

  it("classifies a 429 as rate_limited, never as zero results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 429, headers: { "x-ratelimit-reset": "30" } }));
    const pixabay = await import("../src/providers/pixabay.js");
    const outcome = await pixabay.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "rate_limited", retryAfterSeconds: 30 });
  });

  it("classifies a genuinely empty hits array as zero_results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ total: 0, totalHits: 0, hits: [] }), { status: 200 }));
    const pixabay = await import("../src/providers/pixabay.js");
    const outcome = await pixabay.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "zero_results" });
  });

  it("caches a successful response for 24h — second identical search does not call fetch again", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ total: 0, totalHits: 0, hits: [] }), { status: 200 })
    );
    const pixabay = await import("../src/providers/pixabay.js");
    await pixabay.searchVideos(db, "ocean");
    await pixabay.searchVideos(db, "ocean");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
