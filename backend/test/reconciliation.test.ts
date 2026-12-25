import { describe, it, expect } from "vitest";
import { withTempDb } from "./helpers.js";
import { createEpisode, createProviderRequest } from "../src/db/repo.js";
import { reconcileOnStartup } from "../src/workflow/runner.js";

describe("restart reconciliation", () => {
  it("marks dispatched/polling provider requests as reconciling instead of silently retrying them", () => {
    withTempDb((db) => {
      const ep = createEpisode(db, { targetSeconds: 360, aspectRatio: "16:9", shortsCount: 0 });
      createProviderRequest(db, { episodeId: ep.id, provider: "invideo", operation: "export" });

      const count = reconcileOnStartup(db);
      expect(count).toBe(1);

      const row = db.prepare("SELECT status FROM provider_requests WHERE episode_id = ?").get(ep.id) as { status: string };
      expect(row.status).toBe("reconciling");
    });
  });

  it("leaves already-settled requests alone", () => {
    withTempDb((db) => {
      const ep = createEpisode(db, { targetSeconds: 360, aspectRatio: "16:9", shortsCount: 0 });
      const req = createProviderRequest(db, { episodeId: ep.id, provider: "elevenlabs", operation: "convertWithTimestamps" });
      db.prepare("UPDATE provider_requests SET status = 'succeeded' WHERE id = ?").run(req.id);

      const count = reconcileOnStartup(db);
      expect(count).toBe(0);
    });
  });
});
