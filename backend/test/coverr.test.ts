import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

let db: Database.Database;
let dir: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "kym-coverr-test-"));
  db = (await import("../src/db/client.js")).createDb(join(dir, "test.db"));
  vi.stubEnv("COVERR_API_KEY", "test-key");
  vi.resetModules();
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function hit(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "c1",
    title: "Ocean waves",
    tags: ["ocean"],
    duration: "10.4",
    max_width: 1920,
    max_height: 1080,
    thumbnail: "https://cdn/c1.jpg",
    is_premium: false,
    is_ai_generated: false,
    page_url: "https://coverr.co/videos/c1",
    urls: { mp4: "https://cdn/c1.mp4", mp4_preview: "https://cdn/c1-preview.mp4", mp4_download: "https://cdn/c1-download.mp4" },
    ...overrides,
  };
}

describe("coverr adapter — real request construction", () => {
  it("is not_configured with no key, without calling fetch", async () => {
    vi.stubEnv("COVERR_API_KEY", "");
    vi.resetModules();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const coverr = await import("../src/providers/coverr.js");
    const outcome = await coverr.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "not_configured" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("authenticates with x-api-key and sends query/page_size/urls=true/the free+non-AI filter", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ hits: [] }), { status: 200 }));
    const coverr = await import("../src/providers/coverr.js");
    await coverr.searchVideos(db, "fishing boat at sea", 10);
    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    const url = new URL(String(calledUrl));
    expect(url.pathname).toBe("/videos");
    expect(url.searchParams.get("query")).toBe("fishing boat at sea");
    expect(url.searchParams.get("page_size")).toBe("10");
    expect(url.searchParams.get("urls")).toBe("true");
    expect(url.searchParams.get("filters")).toBe("is_premium:false,is_ai_generated:false");
    expect((init as RequestInit).headers).toMatchObject({ "x-api-key": "test-key" });
  });

  it("uses mp4_download for the real candidate, never mp4_preview", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ hits: [hit()] }), { status: 200 }));
    const coverr = await import("../src/providers/coverr.js");
    const outcome = await coverr.searchVideos(db, "ocean");
    expect(outcome.kind).toBe("selected");
    if (outcome.kind === "selected") {
      expect(outcome.candidate.downloadRef).toBe("https://cdn/c1-download.mp4");
      expect(outcome.candidate.downloadRef).not.toContain("preview");
      expect(outcome.candidate).toMatchObject({ durationSeconds: 10.4, widthPx: 1920, previewUrl: "https://cdn/c1.jpg" });
    }
  });

  it("drops a hit with no mp4_download as not suitable, rather than using its preview", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ hits: [hit({ urls: { mp4_preview: "https://cdn/preview-only.mp4" } })] }), { status: 200 })
    );
    const coverr = await import("../src/providers/coverr.js");
    const outcome = await coverr.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "no_suitable_candidates", consideredCount: 1 });
  });

  it("classifies a 401 as integration_error, never as zero results", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const coverr = await import("../src/providers/coverr.js");
    const outcome = await coverr.searchVideos(db, "ocean");
    expect(outcome.kind).toBe("integration_error");
  });

  it("classifies Coverr's own 403 for the hourly limit as rate_limited", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"message":"Exceeded query limit"}', { status: 403 }));
    const coverr = await import("../src/providers/coverr.js");
    expect(await coverr.searchVideos(db, "sea")).toEqual({ kind: "rate_limited" });
  });

  it("finds clips from earlier searches by title or tag, without a request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ hits: [hit(), hit({ id: "c2", title: "Old town", tags: ["street"] })] }));
    const coverr = await import("../src/providers/coverr.js");
    await coverr.searchVideos(db, "anything");
    expect(coverr.searchSeen(db, "wave").map((c) => c.providerAssetId)).toEqual(["c1"]);
    expect(coverr.searchSeen(db, "ocean street")).toEqual([]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("classifies a 429 as rate_limited", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "60" } }));
    const coverr = await import("../src/providers/coverr.js");
    const outcome = await coverr.searchVideos(db, "ocean");
    expect(outcome).toEqual({ kind: "rate_limited", retryAfterSeconds: 60 });
  });

  it("enforces the local 50 req/hour free-tier budget without calling fetch past the limit", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ hits: [] }), { status: 200 }));
    const coverr = await import("../src/providers/coverr.js");
    for (let i = 0; i < 50; i++) {
      // distinct queries so the 24h cache never short-circuits fetchLive
      await coverr.searchVideos(db, `query-${i}`);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(50);
    const outcome = await coverr.searchVideos(db, "query-51");
    expect(outcome).toEqual({ kind: "rate_limited" });
    expect(fetchSpy).toHaveBeenCalledTimes(50);
  });
});
