import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb, getDb, closeDb } from "../src/db/client.js";
import { buildApp } from "../src/app.js";
import { initRunner } from "../src/workflow/runner.js";

let app: FastifyInstance;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "kym-test-"));
  const db = openDb(dir);
  initRunner(db);
  app = await buildApp(dir);
});

afterAll(async () => {
  await app.close();
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe("script revisions invalidate only the right dependents", () => {
  it("editing an approved script resets to the approval gate and clears old scenes, leaves research alone", async () => {
    const db = getDb();

    const create = await app.inject({
      method: "POST",
      url: "/api/episodes",
      payload: { seedQuery: "test topic", targetDurationSeconds: 360, aspectRatio: "16:9", shortsCount: 0 },
    });
    const ep = create.json();

    // Let the background runner reach AWAITING_SCRIPT_APPROVAL (fixture mode is synchronous-ish but queued).
    await new Promise((r) => setTimeout(r, 500));

    const approve = await app.inject({ method: "POST", url: `/api/episodes/${ep.id}/approve`, payload: {} });
    expect(approve.statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 500));

    const beforeEdit = db.prepare("SELECT stage, approved_script_hash FROM episodes WHERE id = ?").get(ep.id) as {
      stage: string;
      approved_script_hash: string;
    };
    expect(beforeEdit.approved_script_hash).toBeTruthy();
    const scenesBefore = db.prepare("SELECT COUNT(*) as n FROM scenes WHERE episode_id = ?").get(ep.id) as { n: number };
    expect(scenesBefore.n).toBeGreaterThan(0);

    const researchClaimsBefore = db.prepare("SELECT COUNT(*) as n FROM checkpoints WHERE episode_id = ? AND stage = 'RESEARCH'").get(ep.id) as {
      n: number;
    };

    const edit = await app.inject({
      method: "PATCH",
      url: `/api/episodes/${ep.id}/script`,
      payload: { title: "edited title", segments: [{ canonicalText: "نص جديد مختلف تمامًا عن الأول" }] },
    });
    expect(edit.statusCode).toBe(200);
    const after = edit.json();
    expect(after.stage).toBe("AWAITING_SCRIPT_APPROVAL");
    expect(after.approved_script_hash).toBeNull();

    const scenesAfter = db.prepare("SELECT COUNT(*) as n FROM scenes WHERE episode_id = ?").get(ep.id) as { n: number };
    expect(scenesAfter.n).toBe(0); // dependent scenes invalidated

    const researchClaimsAfter = db.prepare("SELECT COUNT(*) as n FROM checkpoints WHERE episode_id = ? AND stage = 'RESEARCH'").get(ep.id) as {
      n: number;
    };
    expect(researchClaimsAfter.n).toBe(researchClaimsBefore.n); // unrelated research left untouched
  });
});
