import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { createEpisode, getEpisode, listEpisodes, updateEpisode, deleteScenesForEpisode } from "../db/repo.js";
import { enqueueEpisode } from "../workflow/runner.js";
import { subscribeEpisode } from "../workflow/events.js";
import { scriptHash } from "../workflow/stageHandlers.js";
import { getDb } from "../db/client.js";
import { ASPECT_RATIOS } from "../workflow/videoFormat.js";

// No default/fallback for either field: the owner must choose both before any project starts,
// and this is enforced here so a request sent outside the UI is rejected the same way.
const CreateEpisodeBody = z.object({
  seedQuery: z.string().min(1),
  targetDurationSeconds: z.number().int().positive(),
  aspectRatio: z.enum(["16:9", "9:16"]),
  shortsCount: z.number().int().min(0).max(3).default(0),
});

const CompleteScopeBody = z.object({
  targetDurationSeconds: z.number().int().positive().optional(),
  aspectRatio: z.enum(["16:9", "9:16"]).optional(),
});

const ApproveBody = z.object({
  budgetAuthorizedUsd: z.number().nonnegative().optional(),
});

const EditScriptBody = z.object({
  title: z.string().optional(),
  segments: z.array(z.object({ canonicalText: z.string().min(1), visualIntent: z.string().optional(), searchTerms: z.array(z.string()).optional() })),
});

export default async function episodeRoutes(app: FastifyInstance) {
  const db = getDb();

  app.get("/api/episodes", async () => listEpisodes(db));

  app.get<{ Params: { id: string } }>("/api/episodes/:id", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    return ep;
  });

  app.post("/api/episodes", async (req, reply) => {
    const body = CreateEpisodeBody.parse(req.body);
    // Shorts are extra vertical cutdowns of a 16:9 landscape master (per the original spec);
    // they aren't a meaningful "additional" output of an already-vertical 9:16 primary.
    if (body.aspectRatio === "9:16" && body.shortsCount > 0) {
      return reply.code(400).send({ error: "shorts_not_applicable_to_9_16", message: "shortsCount only applies when aspectRatio is 16:9" });
    }
    const ep = createEpisode(db, {
      seedQuery: body.seedQuery,
      targetSeconds: body.targetDurationSeconds,
      aspectRatio: body.aspectRatio,
      shortsCount: body.shortsCount,
    });
    enqueueEpisode(ep.id);
    return reply.code(201).send(ep);
  });

  /**
   * Legacy episodes created before aspectRatio/targetDurationSeconds were mandatory have
   * aspect_ratio = NULL. The runner refuses to advance those until this fills in the gap.
   */
  app.patch<{ Params: { id: string } }>("/api/episodes/:id/scope", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    const body = CompleteScopeBody.parse(req.body);
    const fields: Record<string, unknown> = {};
    if (body.aspectRatio) fields.aspect_ratio = body.aspectRatio;
    if (body.targetDurationSeconds) fields.target_seconds = body.targetDurationSeconds;
    if (Object.keys(fields).length === 0) {
      return reply.code(400).send({ error: "nothing_to_update" });
    }
    updateEpisode(db, ep.id, fields);
    const updated = getEpisode(db, ep.id)!;
    const pausedForScope = ep.status === "paused_review" && ep.error_json?.includes("needs_scope_completion");
    if (updated.aspect_ratio && pausedForScope) {
      updateEpisode(db, ep.id, { status: "active", error_json: null });
      enqueueEpisode(ep.id);
    }
    return getEpisode(db, ep.id);
  });

  app.post<{ Params: { id: string } }>("/api/episodes/:id/approve", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    if (ep.stage !== "AWAITING_SCRIPT_APPROVAL") {
      return reply.code(409).send({ error: "not_awaiting_approval", stage: ep.stage });
    }
    const body = ApproveBody.parse(req.body ?? {});
    const text = ep.script_json ? JSON.parse(ep.script_json).segments.map((s: { canonicalText: string }) => s.canonicalText).join(" ") : "";
    const hash = scriptHash(text);
    updateEpisode(db, ep.id, {
      stage: "PRONUNCIATION",
      status: "active",
      approved_at: new Date().toISOString(),
      approved_script_hash: hash,
      budget_authorized_usd: body.budgetAuthorizedUsd ?? env.PAID_SMOKE_TEST_MAX_USD,
    });
    enqueueEpisode(ep.id);
    return getEpisode(db, ep.id);
  });

  /**
   * Edits script content. Only research (independent of the script text) is left alone.
   * If the episode had already moved past approval, this invalidates narration/scenes/timing
   * (they depended on the old text) and sends the episode back to the approval gate.
   */
  app.patch<{ Params: { id: string } }>("/api/episodes/:id/script", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    const body = EditScriptBody.parse(req.body);
    const text = body.segments.map((s) => s.canonicalText).join(" ");
    const hash = scriptHash(text);
    const wasApprovedOrBeyond = Boolean(ep.approved_script_hash) && ep.stage !== "AWAITING_SCRIPT_APPROVAL" && ep.stage !== "SCRIPT";

    const fields: Record<string, unknown> = {
      script_json: JSON.stringify({ title: body.title ?? JSON.parse(ep.script_json ?? "{}").title, segments: body.segments }),
      script_hash: hash,
      script_revision: ep.script_revision + 1,
    };
    if (wasApprovedOrBeyond && hash !== ep.approved_script_hash) {
      fields.stage = "AWAITING_SCRIPT_APPROVAL";
      fields.approved_at = null;
      fields.approved_script_hash = null;
      deleteScenesForEpisode(db, ep.id);
    }
    updateEpisode(db, ep.id, fields);
    return getEpisode(db, ep.id);
  });

  app.post<{ Params: { id: string } }>("/api/episodes/:id/cancel", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    updateEpisode(db, ep.id, { status: "cancelled" });
    return getEpisode(db, ep.id);
  });

  app.post<{ Params: { id: string } }>("/api/episodes/:id/resume", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    updateEpisode(db, ep.id, { status: "active" });
    enqueueEpisode(ep.id);
    return getEpisode(db, ep.id);
  });

  /**
   * A distinct, narrower action from the generic /resume: only for a paused/failed episode
   * that already has narration, assets, and (usually) a timeline — it never touches
   * DISCOVERY/RESEARCH/SCRIPT/VOICE/ASSETS, and genuine script-approval pauses
   * (AWAITING_SCRIPT_APPROVAL) and real provider-confirmation pauses are explicitly out of
   * scope here (the latter is reported back by the stage handler itself, not bypassed).
   * The stage machine's own idempotent checks (an in-flight export job, a missing timeline)
   * decide what actually needs to run — this endpoint only re-enters it.
   */
  app.post<{ Params: { id: string } }>("/api/episodes/:id/resume-export", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    const recoverableStages = ["EDIT", "QC", "EXPORT", "SHORTS"];
    const recoverableStatuses = ["paused_review", "failed"];
    if (!recoverableStages.includes(ep.stage) || !recoverableStatuses.includes(ep.status)) {
      return reply.code(409).send({
        error: "not_a_recoverable_export_failure",
        stage: ep.stage,
        status: ep.status,
        message: "This action only applies to a paused/failed EDIT, QC, EXPORT or SHORTS stage — not a script-approval pause or an active/ready/cancelled episode.",
      });
    }
    // Always step back through EDIT before letting EXPORT/SHORTS run again — timeline_url
    // being set is not proof EDIT actually placed real clips/narration (confirmed live: a
    // project can have a timeline_url while its timeline holds zero clips, zero bin assets).
    // EDIT's own reconciliation is cheap and idempotent when clips/audio are already real and
    // present, so this never re-does completed work; it only ever repairs what's missing.
    const fields: Record<string, unknown> = { status: "active" };
    if (ep.stage === "EXPORT" || ep.stage === "SHORTS") fields.stage = "EDIT";
    updateEpisode(db, ep.id, fields);
    enqueueEpisode(ep.id);
    return reply.code(202).send(getEpisode(db, ep.id));
  });

  app.get<{ Params: { id: string } }>("/api/episodes/:id/events", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    reply.raw.setHeader("Content-Type", "text/event-stream");
    reply.raw.setHeader("Cache-Control", "no-cache");
    reply.raw.setHeader("Connection", "keep-alive");
    reply.raw.flushHeaders();

    const history = db
      .prepare("SELECT * FROM job_events WHERE episode_id = ? ORDER BY created_at ASC")
      .all(req.params.id) as { stage: string; type: string; message: string; progress_pct: number | null; data_json: string | null }[];
    for (const h of history) {
      reply.raw.write(
        `data: ${JSON.stringify({ stage: h.stage, type: h.type, message: h.message, progressPct: h.progress_pct, data: h.data_json ? JSON.parse(h.data_json) : undefined })}\n\n`
      );
    }

    const unsubscribe = subscribeEpisode(req.params.id, (e) => {
      reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    });
    req.raw.on("close", unsubscribe);
  });
}
