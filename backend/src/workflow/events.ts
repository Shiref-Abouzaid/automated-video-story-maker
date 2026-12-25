import { EventEmitter } from "node:events";
import type Database from "better-sqlite3";
import { newId, nowIso } from "../util/ids.js";

export interface JobEvent {
  episodeId: string;
  stage: string;
  type: "progress" | "log" | "error" | "needs_confirmation" | "needs_review";
  message: string;
  progressPct?: number;
  data?: Record<string, unknown>;
}

const bus = new EventEmitter();
bus.setMaxListeners(100);

export function emitJobEvent(db: Database.Database, event: JobEvent): void {
  db.prepare(
    `INSERT INTO job_events (id, episode_id, stage, type, message, progress_pct, data_json, created_at)
     VALUES (@id, @episode_id, @stage, @type, @message, @progress_pct, @data_json, @created_at)`
  ).run({
    id: newId("evt"),
    episode_id: event.episodeId,
    stage: event.stage,
    type: event.type,
    message: event.message,
    progress_pct: event.progressPct ?? null,
    data_json: event.data ? JSON.stringify(event.data) : null,
    created_at: nowIso(),
  });
  bus.emit(event.episodeId, event);
  bus.emit("*", event);
}

export function subscribeEpisode(episodeId: string, handler: (e: JobEvent) => void): () => void {
  bus.on(episodeId, handler);
  return () => bus.off(episodeId, handler);
}
