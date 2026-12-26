import type Database from "better-sqlite3";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { deleteEpisode, updateEpisode } from "../db/repo.js";
import { killFfmpeg } from "../util/ffmpeg.js";
import { dropEpisode } from "./runner.js";

/** Throws when Windows holds a file open; the retries cover a player or FFmpeg that is just closing. */
export function removeFiles(episodeId: string): void {
  const exportsDir = join(env.DATA_DIR, "exports");
  const exported = existsSync(exportsDir) ? readdirSync(exportsDir).filter((name) => name.startsWith(`${episodeId}-`) || name.startsWith(`${episodeId}.`)) : [];
  for (const path of [...exported.map((name) => join(exportsDir, name)), join(env.DATA_DIR, "episodes", episodeId)]) {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** Stops whatever the story is doing, then deletes it. Works on a stuck story too. */
export function removeStory(db: Database.Database, episodeId: string): void {
  updateEpisode(db, episodeId, { status: "cancelled" });
  const stillEnding = dropEpisode(episodeId);
  killFfmpeg(episodeId);
  removeFiles(episodeId);
  deleteEpisode(db, episodeId);
  // The abandoned stage fails on its next database write, but may drop a file before that.
  void stillEnding?.then(() => removeFiles(episodeId)).catch(() => {});
}
