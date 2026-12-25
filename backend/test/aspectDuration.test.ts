import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb, getDb, closeDb } from "../src/db/client.js";
import { buildApp } from "../src/app.js";
import { initRunner } from "../src/workflow/runner.js";
import { createEpisode } from "../src/db/repo.js";
import { probeMp4 } from "../src/util/mp4probe.js";
import { env } from "../src/config/env.js";

let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "kym-aspect-test-"));
  const db = openDb(dir);
  initRunner(db);
  app = await buildApp(dir);
});

afterAll(async () => {
  await app.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

async function waitForStage(id: string, predicate: (ep: { stage: string; status: string }) => boolean, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await app.inject({ method: "GET", url: `/api/episodes/${id}` });
    const ep = res.json();
    if (predicate(ep)) return ep;
    await new Promise((r) => setTimeout(r, 150));
  }
  const res = await app.inject({ method: "GET", url: `/api/episodes/${id}` });
  throw new Error(`Timed out waiting for stage condition; last state: ${JSON.stringify(res.json())}`);
}

describe("aspect ratio and duration are mandatory, no silent fallback", () => {
  it("rejects episode creation missing aspectRatio even outside the UI", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/episodes",
      payload: { seedQuery: "no aspect ratio", targetDurationSeconds: 15 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects episode creation missing targetDurationSeconds even outside the UI", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/episodes",
      payload: { seedQuery: "no duration", aspectRatio: "16:9" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("rejects shortsCount > 0 combined with a 9:16 primary aspect", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/episodes",
      payload: { seedQuery: "bad combo", targetDurationSeconds: 15, aspectRatio: "9:16", shortsCount: 1 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("blocks a legacy episode (no aspect_ratio) from advancing until completed", async () => {
    const db = getDb();
    const ep = createEpisode(db, { targetSeconds: 360, aspectRatio: "16:9", shortsCount: 0 });
    // Simulate a pre-migration row: null out aspect_ratio directly, as a real legacy row would have.
    db.prepare("UPDATE episodes SET aspect_ratio = NULL WHERE id = ?").run(ep.id);

    const { enqueueEpisode } = await import("../src/workflow/runner.js");
    enqueueEpisode(ep.id);
    const paused = await waitForStage(ep.id, (e) => e.status === "paused_review");
    expect(paused.status).toBe("paused_review");
    expect(paused.stage).toBe("DISCOVERY"); // never advanced

    const complete = await app.inject({ method: "PATCH", url: `/api/episodes/${ep.id}/scope`, payload: { aspectRatio: "16:9" } });
    expect(complete.statusCode).toBe(200);
    const resumed = complete.json();
    expect(resumed.status).toBe("active");
    expect(resumed.aspect_ratio).toBe("16:9");
  });
});

describe("a 15-second project carries its aspect ratio and duration through every real stage", () => {
  for (const aspect of ["16:9", "9:16"] as const) {
    it(`${aspect}: exported file has the correct real dimensions and duration, no extra Shorts`, async () => {
      const create = await app.inject({
        method: "POST",
        url: "/api/episodes",
        payload: { seedQuery: `15s test ${aspect}`, targetDurationSeconds: 15, aspectRatio: aspect, shortsCount: 0 },
      });
      expect(create.statusCode).toBe(201);
      const ep = create.json();
      expect(ep.aspect_ratio).toBe(aspect);
      expect(ep.target_seconds).toBe(15);

      await waitForStage(ep.id, (e) => e.stage === "AWAITING_SCRIPT_APPROVAL", 10000);
      const approve = await app.inject({ method: "POST", url: `/api/episodes/${ep.id}/approve`, payload: {} });
      expect(approve.statusCode).toBe(200);

      const ready = await waitForStage(ep.id, (e) => e.status === "ready" || e.status === "paused_review" || e.status === "failed", 15000);
      expect(ready.status).toBe("ready"); // fixture mode must reach a real success, not just stop partway

      // Stage handlers write exports via the global env.DATA_DIR, not this test's own
      // per-file tmpdir (see vitest.config.ts) — so files are looked up there.
      const localPath = join(env.DATA_DIR, "exports", `${ep.id}-${aspect.replace(":", "x")}.mp4`);
      const meta = probeMp4(localPath);
      const expected = aspect === "16:9" ? { widthPx: 1920, heightPx: 1080 } : { widthPx: 1080, heightPx: 1920 };
      expect(meta.widthPx).toBe(expected.widthPx);
      expect(meta.heightPx).toBe(expected.heightPx);
      expect(meta.durationSeconds).toBeCloseTo(15, 0);

      // No alternate-aspect or Shorts file should exist since none was explicitly requested.
      const otherAspect = aspect === "16:9" ? "9x16" : "16x9";
      const strayPath = join(env.DATA_DIR, "exports", `${ep.id}-${otherAspect}.mp4`);
      expect(existsSync(strayPath)).toBe(false);
    });
  }
});
