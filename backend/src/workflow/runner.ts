import type Database from "better-sqlite3";
import { getEpisode, latestCheckpoint, listEpisodes, listScenes, updateEpisode, findPendingProviderRequests, updateProviderRequest } from "../db/repo.js";
import { emitJobEvent } from "./events.js";
import { InsufficientBudgetError, UnresolvedUnknownUsageError } from "../budget/ledger.js";
import { ProviderError } from "../providers/types.js";
import { runAssets } from "./assets.js";
import { renderVideo, shortWindows } from "./render.js";
import { runResearch, runScript, validateScriptForVoice } from "./writing.js";
import { runVoice, type ScriptSegment } from "./voice.js";

let processing = false; // one production job at a time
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

/** Advances one episode by one stage. Runs in the backend, so closing the browser tab is safe. */
async function processOnce(episodeId: string): Promise<void> {
  const d = db();
  const episode = getEpisode(d, episodeId);
  if (!episode || episode.status !== "active") return;

  const pause = (message: string, extra: Record<string, unknown> = {}) => {
    updateEpisode(d, episodeId, { status: "paused_review", error_json: JSON.stringify({ message, ...extra }) });
    emitJobEvent(d, { episodeId, stage: episode.stage, type: "needs_review", message });
  };
  const aspect = episode.aspect_ratio;
  if (!aspect) {
    pause("المشروع ده قديم وناقصه اختيار المقاس. حدده الأول", { code: "needs_scope_completion" });
    return;
  }

  try {
    switch (episode.stage) {
      case "RESEARCH": {
        await runResearch(d, episodeId, episode.seed_query ?? episode.id);
        updateEpisode(d, episodeId, { stage: "SCRIPT" });
        break;
      }
      case "SCRIPT": {
        const research = latestCheckpoint(d, episodeId, "RESEARCH") as { grounded?: { text: string } } | undefined;
        await runScript(d, episodeId, research?.grounded?.text ?? episode.seed_query ?? episode.id, episode.target_seconds);
        return; // now AWAITING_SCRIPT_APPROVAL
      }
      case "AWAITING_SCRIPT_APPROVAL":
      case "READY":
        return;
      case "VOICE": {
        const script = JSON.parse(episode.script_json ?? '{"segments":[]}') as { segments: ScriptSegment[] };
        const validation = validateScriptForVoice(script);
        if (!validation.ok) {
          pause(`النص محتاج تعديل قبل الصوت: ${validation.issues.map((i) => i.detail).join("، ")}`);
          return;
        }
        await runVoice(d, episodeId, script.segments);
        updateEpisode(d, episodeId, { stage: "ASSETS" });
        break;
      }
      case "ASSETS": {
        const { missing } = await runAssets(d, episodeId, aspect);
        if (missing.length > 0) {
          pause(`مالقيتش لقطة لمشهد ${missing.map((i) => i + 1).join(" و")}. اكتب كلمة بحث تانية جنب المشهد، أو راجع مفاتيح Pixabay وCoverr، وبعدها استكمل`);
          return;
        }
        updateEpisode(d, episodeId, { stage: "EDIT" });
        break;
      }
      case "EDIT": {
        await renderVideo(d, episodeId, aspect);
        updateEpisode(d, episodeId, { stage: aspect === "16:9" && episode.shorts_count > 0 ? "SHORTS" : "READY" });
        break;
      }
      case "SHORTS": {
        const scenes = listScenes(d, episodeId);
        const windows = shortWindows(scenes.map((s) => s.start_ms ?? 0), scenes[scenes.length - 1]?.end_ms ?? 0, episode.shorts_count);
        for (const [i, window] of windows.entries()) await renderVideo(d, episodeId, "9:16", { name: `short-${i + 1}`, window });
        updateEpisode(d, episodeId, { stage: "READY" });
        break;
      }
    }
    const after = getEpisode(d, episodeId);
    if (after?.status !== "active") return; // cancelled while the stage was running
    updateEpisode(d, episodeId, after.stage === "READY" ? { status: "ready", error_json: null } : { error_json: null });
    if (after.stage !== "READY") enqueueEpisode(episodeId);
  } catch (err) {
    const message = String(err instanceof Error ? err.message : err);
    const status =
      err instanceof InsufficientBudgetError || err instanceof UnresolvedUnknownUsageError
        ? "paused_budget"
        : err instanceof ProviderError && /unauthoriz/i.test(message)
          ? "needs_reauth"
          : "failed";
    updateEpisode(d, episodeId, { status, error_json: JSON.stringify({ message }) });
    emitJobEvent(d, { episodeId, stage: episode.stage, type: "error", message });
  }
}

/**
 * After a restart: work that was in progress carries on by itself, except where a voice request
 * was cut off mid-flight. That one may already have been charged, so it waits for the owner.
 */
export function recoverOnStartup(d: Database.Database): { resumed: string[]; held: string[] } {
  const held = new Set<string>();
  for (const req of findPendingProviderRequests(d)) {
    updateProviderRequest(d, req.id, { status: "reconciling" });
    if (!req.episode_id || getEpisode(d, req.episode_id)?.status !== "active") continue;
    held.add(req.episode_id);
    const message = `البرنامج اتقفل وطلب ${req.provider} شغال. راجع History في ElevenLabs قبل ما تستأنف، لأن الاستئناف هيولّد الصوت من جديد`;
    updateEpisode(d, req.episode_id, { status: "paused_review", error_json: JSON.stringify({ message }) });
    emitJobEvent(d, { episodeId: req.episode_id, stage: "VOICE", type: "needs_review", message });
  }
  const resumed = listEpisodes(d)
    .filter((e) => e.status === "active" && e.stage !== "AWAITING_SCRIPT_APPROVAL" && e.stage !== "READY")
    .map((e) => e.id);
  resumed.forEach(enqueueEpisode);
  return { resumed, held: [...held] };
}
