import type Database from "better-sqlite3";
import { getEpisode, updateEpisode, findPendingProviderRequests, updateProviderRequest, latestCheckpoint } from "../db/repo.js";
import { emitJobEvent } from "./events.js";
import { InsufficientBudgetError, UnresolvedUnknownUsageError } from "../budget/ledger.js";
import { ProviderError } from "../providers/types.js";
import * as handlers from "./stageHandlers.js";
import type { Stage } from "./stages.js";

let processing = false; // "one paid production job active at a time"
const queue: string[] = [];

export function enqueueEpisode(episodeId: string): void {
  if (!queue.includes(episodeId)) queue.push(episodeId);
  void drainQueue();
}

async function drainQueue(): Promise<void> {
  if (processing) return;
  processing = true;
  try {
    let episodeId: string | undefined;
    // eslint-disable-next-line no-cond-assign
    while ((episodeId = queue.shift())) {
      await processOnce(episodeId).catch(() => {
        /* errors are already recorded on the episode/job events inside processOnce */
      });
    }
  } finally {
    processing = false;
  }
}

let dbRef: Database.Database | undefined;
export function initRunner(db: Database.Database): void {
  dbRef = db;
}

function db(): Database.Database {
  if (!dbRef) throw new Error("Runner not initialized");
  return dbRef;
}

/**
 * Advances one episode by exactly one stage step. A closed browser tab cannot stop this:
 * it runs in the backend process as long as the owner's computer and backend keep running.
 */
async function processOnce(episodeId: string): Promise<void> {
  const d = db();
  const episode = getEpisode(d, episodeId);
  if (!episode || episode.status !== "active") return;

  if (!episode.aspect_ratio) {
    // Legacy episode predating the mandatory aspectRatio/targetDurationSeconds choice —
    // block production until the owner completes it via PATCH /api/episodes/:id/scope.
    updateEpisode(d, episodeId, {
      status: "paused_review",
      error_json: JSON.stringify({ message: "needs_scope_completion: this project is missing an aspect ratio — set it before production can continue" }),
    });
    emitJobEvent(d, {
      episodeId,
      stage: episode.stage,
      type: "error",
      message: "Blocked: this project predates the required aspect-ratio/duration choice. Complete it via PATCH /api/episodes/:id/scope before continuing.",
    });
    return;
  }

  try {
    switch (episode.stage as Stage) {
      case "DISCOVERY": {
        await handlers.runDiscovery(d, episodeId, episode.seed_query ?? episode.id);
        updateEpisode(d, episodeId, { stage: "RESEARCH" });
        break;
      }
      case "RESEARCH": {
        await handlers.runResearch(d, episodeId, episode.seed_query ?? episode.id);
        updateEpisode(d, episodeId, { stage: "SCRIPT" });
        break;
      }
      case "SCRIPT": {
        const research = latestCheckpoint(d, episodeId, "RESEARCH") as { grounded?: { text: string } } | undefined;
        await handlers.runScript(d, episodeId, research?.grounded?.text ?? episode.seed_query ?? episode.id, episode.target_seconds);
        // runScript already advances to AWAITING_SCRIPT_APPROVAL
        break;
      }
      case "AWAITING_SCRIPT_APPROVAL": {
        // Human gate: do nothing until the owner calls the approval endpoint.
        return;
      }
      case "PRONUNCIATION": {
        updateEpisode(d, episodeId, { stage: "VOICE" });
        break;
      }
      case "VOICE": {
        const script = episode.script_json ? JSON.parse(episode.script_json) : { segments: [] };
        const validation = handlers.validateScriptForVoice(script);
        if (!validation.ok) {
          updateEpisode(d, episodeId, {
            status: "paused_review",
            error_json: JSON.stringify({ message: "Script fails number-spelling/opening-style rules — fix and re-approve before voice generation", issues: validation.issues }),
          });
          emitJobEvent(d, {
            episodeId,
            stage: "VOICE",
            type: "error",
            message: "Blocked before calling ElevenLabs: script violates number-spelling or opening-style rules",
            data: { issues: validation.issues },
          });
          return;
        }
        const fullText = script.segments.map((s: { canonicalText: string }) => s.canonicalText).join(" ");
        const voiceResult = await handlers.runVoice(d, episodeId, fullText);
        handlers.runShotPlan(d, episodeId, script);
        handlers.mapSegmentTimings(d, episodeId, voiceResult.characters);
        updateEpisode(d, episodeId, { stage: "SHOT_PLAN" });
        break;
      }
      case "SHOT_PLAN": {
        updateEpisode(d, episodeId, { stage: "ASSETS" });
        break;
      }
      case "ASSETS": {
        await handlers.runAssets(d, episodeId, episode.aspect_ratio!);
        updateEpisode(d, episodeId, { stage: "EDIT" });
        break;
      }
      case "EDIT": {
        // Builds (or reuses) the real persisted InVideo timeline before QC/EXPORT ever run.
        // If timeline_url is already set, this is a no-op — resuming never rebuilds it or
        // re-spends on add_media.
        const outcome = await handlers.runEditTimeline(d, episodeId, episode.aspect_ratio!, episode.timeline_url);
        if (outcome.blocked) {
          updateEpisode(d, episodeId, { status: "paused_review" });
          return;
        }
        updateEpisode(d, episodeId, { stage: "QC" });
        break;
      }
      case "QC": {
        updateEpisode(d, episodeId, { stage: "EXPORT" });
        break;
      }
      case "EXPORT": {
        // The primary export always uses the owner's chosen aspect ratio — never a hardcoded
        // one — and nothing else runs automatically unless shortsCount was explicitly requested.
        const outcome = await handlers.runEditAndExport(d, episodeId, episode.aspect_ratio!, episode.target_seconds, episode.timeline_url);
        if (outcome.blocked) {
          updateEpisode(d, episodeId, { status: "paused_review" });
          return;
        }
        const wantsShorts = episode.aspect_ratio === "16:9" && episode.shorts_count > 0;
        updateEpisode(d, episodeId, { stage: wantsShorts ? "SHORTS" : "READY", status: wantsShorts ? "active" : "ready" });
        break;
      }
      case "SHORTS": {
        // Explicit, additional request only — a vertical cutdown of the 16:9 master, never
        // produced unless shortsCount was set at creation. Reuses the same persisted timeline.
        const outcome = await handlers.runEditAndExport(d, episodeId, "9:16", Math.min(episode.target_seconds, 60), episode.timeline_url);
        if (outcome.blocked) {
          updateEpisode(d, episodeId, { status: "paused_review" });
          return;
        }
        updateEpisode(d, episodeId, { stage: "READY", status: "ready" });
        break;
      }
      case "READY":
        return;
    }
    enqueueEpisode(episodeId); // step to the next stage on the next drain tick
  } catch (err) {
    if (err instanceof InsufficientBudgetError || err instanceof UnresolvedUnknownUsageError) {
      updateEpisode(d, episodeId, { status: "paused_budget", error_json: JSON.stringify({ message: err.message }) });
      emitJobEvent(d, { episodeId, stage: episode.stage, type: "error", message: err.message });
      return;
    }
    if (err instanceof ProviderError && /unauthoriz/i.test(err.message)) {
      updateEpisode(d, episodeId, { status: "needs_reauth", error_json: JSON.stringify({ message: err.message, provider: err.provider }) });
      emitJobEvent(d, { episodeId, stage: episode.stage, type: "error", message: err.message });
      return;
    }
    updateEpisode(d, episodeId, { status: "failed", error_json: JSON.stringify({ message: String(err) }) });
    emitJobEvent(d, { episodeId, stage: episode.stage, type: "error", message: String(err instanceof Error ? err.message : err) });
  }
}

/**
 * Restart recovery: reconciles any provider_requests left dispatched/polling before an
 * ambiguous shutdown. We only mark them "reconciling" here — never re-issue a paid call
 * automatically — and surface them for the owner via job events / the dashboard.
 */
export function reconcileOnStartup(d: Database.Database): number {
  const pending = findPendingProviderRequests(d);
  for (const req of pending) {
    updateProviderRequest(d, req.id, { status: "reconciling" });
    if (req.episode_id) {
      emitJobEvent(d, {
        episodeId: req.episode_id,
        stage: "EXPORT",
        type: "needs_review",
        message: `Found an in-flight ${req.provider} ${req.operation} request (id ${req.id}) from before a backend restart. It was not retried automatically — check its status with the provider before resubmitting.`,
      });
    }
  }
  return pending.length;
}
