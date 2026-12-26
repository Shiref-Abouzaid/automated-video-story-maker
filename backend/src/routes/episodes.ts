import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/env.js";
import { createEpisode, getEpisode, listEpisodes, updateEpisode, deleteScenesForEpisode, getScene } from "../db/repo.js";
import { enqueueEpisode } from "../workflow/runner.js";
import { removeFiles, removeStory } from "../workflow/remove.js";
import { subscribeEpisode } from "../workflow/events.js";
import { archiveTake, readTake, scriptHash } from "../workflow/voice.js";
import { swapClip, videoOutdated } from "../workflow/assets.js";
import { validateScriptForVoice } from "../workflow/writing.js";
import { getDb } from "../db/client.js";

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

const ReplaceSceneBody = z.object({ query: z.string().max(60).optional() });

const EditScriptBody = z.object({
  title: z.string().optional(),
  segments: z
    .array(z.object({ canonicalText: z.string().trim().min(1), visualIntent: z.string().optional(), searchTerms: z.array(z.string()).optional(), archiveQuery: z.string().optional() }))
    .min(1),
});

export default async function episodeRoutes(app: FastifyInstance) {
  const db = getDb();
  const swapping = new Set<string>(); // episodes with a clip swap under way

  app.get("/api/episodes", async () => listEpisodes(db));

  app.get<{ Params: { id: string } }>("/api/episodes/:id", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    return { ...ep, video_outdated: videoOutdated(db, ep.id) };
  });

  /** Deletes the story with its voice, clips and videos, stopping it first if it is running. There is no undo. */
  app.delete<{ Params: { id: string } }>("/api/episodes/:id", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found", message: "القصة دي اتمسحت قبل كده" });
    try {
      removeStory(db, ep.id);
    } catch (err) {
      req.log.warn(err);
      return reply.code(409).send({ error: "file_in_use", message: "فيه ملف من القصة مفتوح في برنامج تاني. اقفله وجرّب تاني" });
    }
    return reply.code(204).send();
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
    const segments = ep.script_json ? (JSON.parse(ep.script_json) as { segments: { canonicalText: string }[] }).segments : [];
    const { issues } = validateScriptForVoice({ segments });
    if (issues.length > 0) return reply.code(400).send({ error: "script_rules", message: `عدّل النص الأول: ${issues.map((i) => i.detail).join("، ")}` });
    const text = segments.map((s) => s.canonicalText).join(" ");
    const hash = scriptHash(text);
    updateEpisode(db, ep.id, {
      stage: "VOICE",
      status: "active",
      approved_at: new Date().toISOString(),
      approved_script_hash: hash,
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
    if (ep.status === "active" && ep.stage !== "AWAITING_SCRIPT_APPROVAL") return reply.code(409).send({ error: "busy", message: "التنفيذ بدأ خلاص. استنى لما يخلص" });
    const body = EditScriptBody.parse(req.body);
    const text = body.segments.map((s) => s.canonicalText).join(" ");
    const hash = scriptHash(text);
    const wasApprovedOrBeyond = Boolean(ep.approved_script_hash) && ep.stage !== "AWAITING_SCRIPT_APPROVAL" && ep.stage !== "SCRIPT";

    // Untouched lines keep their planned picture; new and reworded ones get a fresh plan later.
    const old = JSON.parse(ep.script_json ?? "{}") as { title?: string; segments?: { canonicalText: string }[] };
    const segments = body.segments.map((s) => ({ ...old.segments?.find((o) => o.canonicalText === s.canonicalText), ...s }));
    const fields: Record<string, unknown> = {
      script_json: JSON.stringify({ title: body.title ?? old.title, segments }),
      script_hash: hash,
      script_revision: ep.script_revision + 1,
    };
    if (wasApprovedOrBeyond && hash !== ep.approved_script_hash) {
      fields.stage = "AWAITING_SCRIPT_APPROVAL";
      fields.status = "active";
      fields.error_json = null;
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
    if (ep.status === "active" || ep.status === "ready") return ep;
    // Rendering restarts from ASSETS, which only fills in clips that are actually missing on disk.
    const stage = ep.stage === "EDIT" || ep.stage === "SHORTS" ? "ASSETS" : ep.stage;
    updateEpisode(db, ep.id, { status: "active", stage, error_json: null });
    enqueueEpisode(ep.id);
    return getEpisode(db, ep.id);
  });

  /**
   * Swaps one scene's clip in place and answers when the new one is ready to watch. The finished
   * video is left as it is until /render. Search words are optional.
   */
  app.post<{ Params: { id: string; sceneId: string } }>("/api/episodes/:id/scenes/:sceneId/replace", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    const scene = getScene(db, req.params.sceneId);
    if (!ep || !scene || scene.episode_id !== ep.id) return reply.code(404).send({ error: "not_found" });
    if (ep.status === "active" || !ep.aspect_ratio) return reply.code(409).send({ error: "busy", message: "الحلقة شغالة دلوقتي. استنى لما تخلص وبعدها غيّر" });
    if (swapping.has(ep.id)) return reply.code(409).send({ error: "busy", message: "فيه لقطة بتتغير دلوقتي. استنى ثواني" });
    const query = ReplaceSceneBody.parse(req.body ?? {}).query?.trim();
    if (query && !/[a-z]{3}/i.test(query)) {
      return reply.code(400).send({ error: "bad_query", message: "اكتب كلمة أو كلمتين بالإنجليزي لحاجة بتتشاف، زي: prison cell" });
    }
    swapping.add(ep.id);
    try {
      const swap = await swapClip(db, ep.id, scene.id, ep.aspect_ratio, query);
      if (swap.ok) return swap;
      const why = swap.unavailable ? ` فيه مصادر مش شغالة دلوقتي (${swap.unavailable})` : " جرّب كلمة بحث مختلفة";
      return reply.code(404).send({ error: "nothing_found", message: `مالقيتش لقطة تانية، فسبت اللي موجودة.${why}` });
    } finally {
      swapping.delete(ep.id);
      if (!getEpisode(db, ep.id)) removeFiles(ep.id); // deleted while the new clip was downloading
    }
  });

  /** Rebuilds the video with the clips chosen now. Runs on this machine and costs nothing. */
  app.post<{ Params: { id: string } }>("/api/episodes/:id/render", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    if (ep.status === "active" || swapping.has(ep.id)) return reply.code(409).send({ error: "busy", message: "استنى لما الشغل الحالي يخلص" });
    if (!["READY", "ASSETS", "EDIT", "SHORTS"].includes(ep.stage)) return reply.code(409).send({ error: "too_early", message: "الحلقة لسه ماوصلتش للتركيب" });
    updateEpisode(db, ep.id, { stage: "ASSETS", status: "active", error_json: null });
    enqueueEpisode(ep.id);
    return reply.code(202).send(getEpisode(db, ep.id));
  });

  /** Records the approved script again with the current voice and model. Spends voice credits. */
  app.post<{ Params: { id: string } }>("/api/episodes/:id/regenerate-voice", async (req, reply) => {
    const ep = getEpisode(db, req.params.id);
    if (!ep) return reply.code(404).send({ error: "not_found" });
    if (ep.status === "active") return reply.code(409).send({ error: "busy", message: "الحلقة شغالة دلوقتي. استنى لما تخلص" });
    if (!ep.approved_script_hash || ep.approved_script_hash !== ep.script_hash) {
      return reply.code(409).send({ error: "not_approved", message: "وافق على النص الأول" });
    }
    archiveTake(ep.id);
    updateEpisode(db, ep.id, { stage: "VOICE", status: "active", error_json: null });
    enqueueEpisode(ep.id);
    return reply.code(202).send(getEpisode(db, ep.id));
  });

  /** How the narration was made. Null for takes older than this record. */
  app.get<{ Params: { id: string } }>("/api/episodes/:id/voice", async (req) => {
    const take = readTake(req.params.id);
    if (!take) return { take: null, currentModel: env.ELEVENLABS_MODEL_ID };
    const { characters: _characters, textHash: _textHash, ...rest } = take;
    return { take: rest, currentModel: env.ELEVENLABS_MODEL_ID };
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
