import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "../config/env.js";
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
  modelId: string;
  voiceId: string;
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
      details: { voiceId: match.voiceId, voiceName: match.name, modelId: env.ELEVENLABS_MODEL_ID },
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
  const outputFormat = "mp3_44100_128" as const;
  const res = await el.textToSpeech.convertWithTimestamps(env.ELEVENLABS_VOICE_ID, {
    text,
    modelId: env.ELEVENLABS_MODEL_ID,
    outputFormat,
  });

  const base64 = res.audioBase64;
  if (!base64) {
    throw new ProviderError("elevenlabs", "tts", "No audio returned from convertWithTimestamps", true);
  }
  mkdirSync(outDir, { recursive: true });
  const localPath = join(outDir, `${fileBaseName}.mp3`);
  writeFileSync(localPath, Buffer.from(base64, "base64"));

  const alignment = res.alignment;
  const characters: SpeechTimingCharacter[] = alignment
    ? alignment.characters.map((character, i) => ({
        character,
        startSeconds: alignment.characterStartTimesSeconds[i] ?? 0,
        endSeconds: alignment.characterEndTimesSeconds[i] ?? 0,
      }))
    : [];
  const durationSeconds = characters.length > 0 ? (characters[characters.length - 1]?.endSeconds ?? 0) : 0;

  return {
    localPath,
    durationSeconds,
    characters,
    modelId: env.ELEVENLABS_MODEL_ID,
    voiceId: env.ELEVENLABS_VOICE_ID,
    outputFormat,
    fixture: false,
  };
}

/** Rough pre-flight estimate: ElevenLabs bills per input character against the plan's character quota. */
export function estimateCharacterCount(text: string): number {
  return text.length;
}
