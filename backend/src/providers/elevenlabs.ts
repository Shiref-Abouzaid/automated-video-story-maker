import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
import { probeMedia } from "../util/ffmpeg.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import * as fixtures from "../fixtures/elevenlabs.fixtures.js";

export interface VoiceInfo {
  voiceId: string;
  name: string;
}

export interface SpeechTimingCharacter {
  character: string;
  startSeconds: number;
  endSeconds: number;
}

export interface SpeechResult {
  localPath: string;
  durationSeconds: number;
  characters: SpeechTimingCharacter[];
  timing: "exact" | "estimated";
  modelId: string;
  voiceId: string;
  voiceSettings: unknown; // exactly what was sent
  outputFormat: string;
  fixture: boolean;
}

function client(): ElevenLabsClient {
  if (!env.ELEVENLABS_API_KEY) {
    throw new ProviderError("elevenlabs", "auth", "ELEVENLABS_API_KEY is not configured", false, "Set ELEVENLABS_API_KEY in .env");
  }
  return new ElevenLabsClient({ apiKey: env.ELEVENLABS_API_KEY });
}

export function isConfigured(): boolean {
  return env.ELEVENLABS_API_KEY.length > 0 && env.ELEVENLABS_VOICE_ID.length > 0;
}

export async function listVoices(): Promise<VoiceInfo[]> {
  const el = client();
  const res = await el.voices.getAll();
  return (res.voices ?? []).map((v) => ({ voiceId: v.voiceId, name: v.name ?? v.voiceId }));
}

/**
 * The voice's saved settings, in the form the model accepts. They are always sent with the take:
 * left out, eleven_v4 used no similarity value at all, while the website sends 0.75 and so sounds
 * closer to the owner. The fallbacks are the website's defaults.
 */
export async function getVoiceSettings() {
  const saved = await client()
    .voices.settings.get(env.ELEVENLABS_VOICE_ID)
    .catch(() => undefined); // the key may lack the permission; never blocks narration
  const settings = { stability: saved?.stability ?? 0.5, similarityBoost: saved?.similarityBoost ?? 0.75 };
  if (env.ELEVENLABS_MODEL_ID.startsWith("eleven_v4")) return settings; // v4 has only these two
  return { ...settings, style: saved?.style ?? 0, useSpeakerBoost: saved?.useSpeakerBoost ?? true, speed: saved?.speed ?? 1 };
}

/** What ElevenLabs itself recorded for recent takes, on the website and through the API. Read-only and free. */
export async function recentTakes(limit = 40) {
  const el = client();
  const [history, voices] = await Promise.all([el.history.list({ pageSize: limit }), el.voices.getAll()]);
  return {
    voices: (voices.voices ?? [])
      .filter((v) => v.category !== "premade")
      .map((v) => ({ voiceId: v.voiceId, name: v.name, category: v.category, settings: v.settings, trainedFor: v.fineTuning?.state, samples: v.samples?.length })),
    takes: (history.history ?? []).map((h) => ({
      at: new Date(h.dateUnix * 1000).toISOString(),
      source: h.source,
      modelId: h.modelId,
      // v4 takes keep the voice on each dialogue line instead of on the item itself.
      voices: h.voiceId ? [`${h.voiceName} (${h.voiceId})`] : [...new Set(h.dialogue?.map((d) => `${d.voiceName} (${d.voiceId})`))],
      settings: h.settings,
      outputFormat: h.outputFormat,
      text: (h.text ?? h.dialogue?.map((d) => d.text).join(" ") ?? "").slice(0, 120),
    })),
  };
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!env.ELEVENLABS_API_KEY) {
    return { provider: "elevenlabs", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  try {
    const voices = await listVoices();
    if (!env.ELEVENLABS_VOICE_ID) {
      return {
        provider: "elevenlabs",
        state: "configured_untested",
        lastCheckedAt: new Date().toISOString(),
        lastError: "ELEVENLABS_VOICE_ID is not set",
        details: { availableVoices: voices.length },
      };
    }
    const match = voices.find((v) => v.voiceId === env.ELEVENLABS_VOICE_ID);
    if (!match) {
      return {
        provider: "elevenlabs",
        state: "unauthorized",
        lastCheckedAt: new Date().toISOString(),
        lastError: `Configured voice ${env.ELEVENLABS_VOICE_ID} is not accessible on this account`,
        details: { availableVoices: voices.length },
      };
    }
    return {
      provider: "elevenlabs",
      state: "connected",
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      details: { voiceId: match.voiceId, voiceName: match.name, modelId: env.ELEVENLABS_MODEL_ID, voiceSettings: await getVoiceSettings() },
    };
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err);
    return {
      provider: "elevenlabs",
      state: /401|unauthoriz/i.test(msg) ? "unauthorized" : "error",
      lastCheckedAt: new Date().toISOString(),
      lastError: msg,
      details: {},
    };
  }
}

/**
 * Generates one narration take with character-level timing via the documented
 * speech-with-timing endpoint, and writes the audio to local storage immediately
 * (never relies on a provider-hosted URL as permanent storage).
 */
export async function generateSpeechWithTiming(text: string, outDir: string, fileBaseName: string): Promise<SpeechResult> {
  if (!isConfigured()) {
    return fixtures.speechFixture(outDir, fileBaseName);
  }
  const voices = await listVoices();
  const match = voices.find((v) => v.voiceId === env.ELEVENLABS_VOICE_ID);
  if (!match) {
    throw new ProviderError(
      "elevenlabs",
      "voice-resolve",
      `Configured voice ${env.ELEVENLABS_VOICE_ID} is not available on this account`,
      false,
      "Re-check ELEVENLABS_VOICE_ID or re-authorize the account that owns the cloned voice"
    );
  }
  const el = client();
  const voiceSettings = await getVoiceSettings();
  const outputFormat = "mp3_44100_128" as const;
  const res = await el.textToSpeech.convertWithTimestamps(env.ELEVENLABS_VOICE_ID, {
    text,
    modelId: env.ELEVENLABS_MODEL_ID,
    outputFormat,
    voiceSettings,
  });

  const base64 = res.audioBase64;
  if (!base64) {
    throw new ProviderError("elevenlabs", "tts", "No audio returned from convertWithTimestamps", true);
  }
  mkdirSync(outDir, { recursive: true });
  const localPath = join(outDir, `${fileBaseName}.mp3`);
  writeFileSync(localPath, Buffer.from(base64, "base64"));

  const { durationSeconds } = await probeMedia(localPath);
  const a = res.alignment;
  // Scenes and captions are timed by character position in `text`. If a model returns no timing,
  // or timing for different text, an even spread keeps a paid take usable.
  const timed = a !== undefined && a.characters.join("") === text;
  const characters: SpeechTimingCharacter[] = timed
    ? a.characters.map((character, i) => ({ character, startSeconds: a.characterStartTimesSeconds[i] ?? 0, endSeconds: a.characterEndTimesSeconds[i] ?? 0 }))
    : Array.from({ length: text.length }, (_, i) => ({
        character: text[i]!,
        startSeconds: (i / text.length) * durationSeconds,
        endSeconds: ((i + 1) / text.length) * durationSeconds,
      }));

  return {
    localPath,
    durationSeconds,
    characters,
    timing: timed ? "exact" : "estimated",
    modelId: env.ELEVENLABS_MODEL_ID,
    voiceId: env.ELEVENLABS_VOICE_ID,
    voiceSettings,
    outputFormat,
    fixture: false,
  };
}
