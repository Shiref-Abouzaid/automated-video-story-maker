import type { FastifyInstance } from "fastify";
import { getDb } from "../db/client.js";
import * as gemini from "../providers/gemini.js";
import * as youtube from "../providers/youtube.js";
import * as elevenlabs from "../providers/elevenlabs.js";
import * as pixabay from "../providers/pixabay.js";
import * as coverr from "../providers/coverr.js";
import type { ProviderStatusReport } from "../providers/types.js";

function persistStatus(report: ProviderStatusReport) {
  const db = getDb();
  db.prepare(
    `INSERT INTO provider_status (provider, state, last_checked_at, last_error, details_json, updated_at)
     VALUES (@provider, @state, @last_checked_at, @last_error, @details_json, @updated_at)
     ON CONFLICT(provider) DO UPDATE SET state=excluded.state, last_checked_at=excluded.last_checked_at,
       last_error=excluded.last_error, details_json=excluded.details_json, updated_at=excluded.updated_at`
  ).run({
    provider: report.provider,
    state: report.state,
    last_checked_at: report.lastCheckedAt,
    last_error: report.lastError,
    details_json: JSON.stringify(report.details),
    updated_at: new Date().toISOString(),
  });
}

export default async function connectionRoutes(app: FastifyInstance) {
  app.get("/api/connections", async () => {
    const [g, y, e, pb, cv] = await Promise.all([
      gemini.checkConnection(),
      youtube.checkConnection(),
      elevenlabs.checkConnection(),
      pixabay.checkConnection(),
      coverr.checkConnection(),
    ]);
    for (const r of [g, y, e, pb, cv]) persistStatus(r);
    return { gemini: g, youtube: y, elevenlabs: e, pixabay: pb, coverr: cv };
  });

  // Independent diagnostics (point 5): each test calls the real backend adapter with a fixed
  // query, never research/narration/generation/export, and reports the real outcome kind —
  // never silently turned into "zero results" if it was actually a configuration/integration
  // problem.
  app.get("/api/connections/pixabay/test-search", async (_req, reply) => {
    const start = Date.now();
    try {
      const outcome = await pixabay.searchVideos(getDb(), "ocean");
      const elapsedMs = Date.now() - start;
      if (outcome.kind === "selected") {
        return {
          provider: "pixabay",
          query: "ocean",
          outcome: "selected",
          elapsedMs,
          resultCount: outcome.allCandidates.length,
          sample: outcome.allCandidates.slice(0, 3).map((c) => ({ id: c.providerAssetId, preview: c.previewUrl ?? c.sourcePageUrl })),
        };
      }
      return {
        provider: "pixabay",
        query: "ocean",
        outcome: outcome.kind,
        elapsedMs,
        resultCount: 0,
        detail: outcome.kind === "integration_error" ? outcome.message : outcome.kind === "no_suitable_candidates" ? `${outcome.consideredCount} considered` : undefined,
      };
    } catch (err) {
      return reply.code(502).send({ provider: "pixabay", query: "ocean", outcome: "integration_error", elapsedMs: Date.now() - start, detail: String(err instanceof Error ? err.message : err) });
    }
  });

  app.get("/api/connections/coverr/test-search", async (_req, reply) => {
    const start = Date.now();
    try {
      const outcome = await coverr.searchVideos(getDb(), "ocean");
      const elapsedMs = Date.now() - start;
      if (outcome.kind === "selected") {
        return {
          provider: "coverr",
          query: "ocean",
          outcome: "selected",
          elapsedMs,
          resultCount: outcome.allCandidates.length,
          sample: outcome.allCandidates.slice(0, 3).map((c) => ({ id: c.providerAssetId, preview: c.previewUrl ?? c.sourcePageUrl })),
        };
      }
      return {
        provider: "coverr",
        query: "ocean",
        outcome: outcome.kind,
        elapsedMs,
        resultCount: 0,
        detail: outcome.kind === "integration_error" ? outcome.message : outcome.kind === "no_suitable_candidates" ? `${outcome.consideredCount} considered` : undefined,
      };
    } catch (err) {
      return reply.code(502).send({ provider: "coverr", query: "ocean", outcome: "integration_error", elapsedMs: Date.now() - start, detail: String(err instanceof Error ? err.message : err) });
    }
  });

  app.get("/api/connections/elevenlabs/history", async (_req, reply) => {
    try {
      return await elevenlabs.recentTakes();
    } catch (err) {
      return reply.code(502).send({ error: String(err instanceof Error ? err.message : err) });
    }
  });

  app.get("/api/connections/elevenlabs/voices", async (_req, reply) => {
    try {
      return await elevenlabs.listVoices();
    } catch (err) {
      return reply.code(502).send({ error: String(err instanceof Error ? err.message : err) });
    }
  });
}
