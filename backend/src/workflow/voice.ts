import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { emitJobEvent } from "./events.js";
import * as elevenlabs from "../providers/elevenlabs.js";
import type { SpeechTimingCharacter } from "../providers/elevenlabs.js";
import { reserveBudget, commitReservation, releaseReservation } from "../budget/ledger.js";
import { createProviderRequest, deleteScenesForEpisode, insertScene, listScenes, updateProviderRequest, updateScene } from "../db/repo.js";
import { applyPronunciationDictionary, type PronunciationEntry } from "../util/pronunciation.js";

export function scriptHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Saved beside every take: exactly how it was made, plus per-character timing for captions. */
export interface TakeInfo {
  textHash: string;
  file: string;
  fixture: boolean;
  modelId: string;
  voiceId: string;
  voiceSettings: unknown;
  outputFormat: string;
  durationSeconds: number;
  timing?: "exact" | "estimated";
  createdAt: string;
  characters: SpeechTimingCharacter[];
}

const TAKE = "take-1";
const audioDir = (episodeId: string) => join(env.DATA_DIR, "episodes", episodeId, "audio");
const takeInfoPath = (episodeId: string) => join(audioDir(episodeId), `${TAKE}.json`);

/** Undefined for takes made before this file existed. */
export function readTake(episodeId: string): TakeInfo | undefined {
  try {
    return JSON.parse(readFileSync(takeInfoPath(episodeId), "utf8")) as TakeInfo;
  } catch {
    return undefined;
  }
}

export function narrationAudioPath(episodeId: string): string {
  return join(audioDir(episodeId), readTake(episodeId)?.file ?? `${TAKE}.mp3`);
}

/** Sets the current take aside, so the next VOICE run records a new one. The old audio is kept. */
export function archiveTake(episodeId: string): void {
  const audio = narrationAudioPath(episodeId);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  if (existsSync(audio)) renameSync(audio, audio.replace(/(\.\w+)$/, `-old-${stamp}$1`));
  if (existsSync(takeInfoPath(episodeId))) renameSync(takeInfoPath(episodeId), join(audioDir(episodeId), `${TAKE}-old-${stamp}.json`));
}

export interface ScriptSegment {
  canonicalText: string;
  visualIntent?: string;
  searchTerms?: string[];
}

/** Speaks the approved script once and lays out one timed scene per segment. */
export async function runVoice(db: Database.Database, episodeId: string, segments: ScriptSegment[]): Promise<void> {
  const dictionary = db.prepare("SELECT word, alias FROM pronunciation_dictionary WHERE active = 1").all() as PronunciationEntry[];
  const spoken = segments.map((s) => applyPronunciationDictionary(s.canonicalText, dictionary));
  const text = spoken.join(" ");

  // A take of this exact text is already paid for: reuse it, even if global voice settings changed.
  const existing = readTake(episodeId);
  const reusable = existing && !existing.fixture && existing.textHash === scriptHash(text) && existsSync(narrationAudioPath(episodeId));
  const take = reusable ? existing : await generateTake(db, episodeId, text);
  if (reusable) emitJobEvent(db, { episodeId, stage: "VOICE", type: "log", message: "الصوت متسجل قبل كده لنفس النص، فاستخدمته من غير توليد جديد" });

  // Re-recording the same script keeps its scenes, and so the clips already chosen for them.
  const scenes = listScenes(db, episodeId);
  if (scenes.length === segments.length && scenes.every((s, i) => s.canonical_text === segments[i]!.canonicalText)) {
    scenes.forEach((s, i) => updateScene(db, s.id, { speech_text: spoken[i]! }));
  } else {
    deleteScenesForEpisode(db, episodeId);
    segments.forEach((seg, i) =>
      insertScene(db, {
        episodeId,
        segmentIndex: i,
        canonicalText: seg.canonicalText,
        speechText: spoken[i]!,
        visualIntent: seg.visualIntent,
        searchTerms: seg.searchTerms,
      })
    );
  }
  mapSegmentTimings(db, episodeId, take.characters);
}

async function generateTake(db: Database.Database, episodeId: string, text: string): Promise<TakeInfo> {
  const reservationId = elevenlabs.isConfigured()
    ? reserveBudget(db, {
        provider: "elevenlabs",
        estimatedUsd: 0, // counted against the plan's character quota, not billed per call
        description: `Narration take (${text.length} chars) for episode ${episodeId}`,
        pricingSource: "https://elevenlabs.io/pricing",
        pricingUnit: "characters against plan quota",
        episodeId,
      })
    : undefined;
  const request = createProviderRequest(db, { episodeId, provider: "elevenlabs", operation: "convertWithTimestamps", reservationId });
  try {
    const result = await elevenlabs.generateSpeechWithTiming(text, audioDir(episodeId), TAKE);
    const { localPath, ...made } = result;
    const take: TakeInfo = { ...made, textHash: scriptHash(text), file: localPath.split(/[\\/]/).pop()!, createdAt: new Date().toISOString() };
    writeFileSync(takeInfoPath(episodeId), JSON.stringify(take), "utf8");
    updateProviderRequest(db, request.id, {
      status: "succeeded",
      request_json: JSON.stringify({ modelId: take.modelId, voiceId: take.voiceId, voiceSettings: take.voiceSettings, characters: text.length }),
    });
    if (reservationId) commitReservation(db, reservationId);
    emitJobEvent(db, {
      episodeId,
      stage: "VOICE",
      type: "progress",
      message: take.fixture ? "صوت تجريبي صامت (مفاتيح ElevenLabs مش موجودة)" : `الصوت جاهز: ${take.durationSeconds.toFixed(1)} ثانية`,
      progressPct: 100,
      data: { fixture: take.fixture, timing: take.timing, durationSeconds: take.durationSeconds, modelId: take.modelId, voiceSettings: take.voiceSettings },
    });
    return take;
  } catch (err) {
    updateProviderRequest(db, request.id, { status: "failed", error_json: JSON.stringify({ message: String(err) }) });
    if (reservationId) releaseReservation(db, reservationId);
    throw err;
  }
}

/** Finds each scene's span by its character offset in the text that was actually spoken. */
export function mapSegmentTimings(db: Database.Database, episodeId: string, characters: { startSeconds: number; endSeconds: number }[]) {
  let offset = 0;
  for (const scene of listScenes(db, episodeId)) {
    const len = scene.speech_text.length;
    const startChar = characters[offset];
    const endChar = characters[Math.min(offset + len - 1, characters.length - 1)];
    if (startChar && endChar) {
      updateScene(db, scene.id, { start_ms: Math.round(startChar.startSeconds * 1000), end_ms: Math.round(endChar.endSeconds * 1000) });
    }
    offset += len + 1; // +1 for the joining space
  }
}
