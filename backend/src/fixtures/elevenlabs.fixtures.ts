import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { SpeechResult, SpeechTimingCharacter } from "../providers/elevenlabs.js";
import { SAMPLE_SCRIPT_SEGMENTS, sampleFullText } from "./script.sample.js";

/** Writes a minimal silent WAV file — not an MP3, and not real narration audio. */
function writeSilentWav(path: string, durationSeconds: number, sampleRate = 44100): void {
  const numSamples = Math.max(1, Math.round(durationSeconds * sampleRate));
  const dataSize = numSamples * 2; // 16-bit mono
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  // remaining bytes are already zero (silence)
  writeFileSync(path, buffer);
}

const ARABIC_CHARS_PER_SECOND = 13; // rough placeholder pace for synthetic timing only

export function speechFixture(outDir: string, fileBaseName: string): SpeechResult {
  const text = sampleFullText();
  const durationSeconds = text.length / ARABIC_CHARS_PER_SECOND;
  mkdirSync(outDir, { recursive: true });
  const localPath = join(outDir, `${fileBaseName}.fixture.wav`);
  writeSilentWav(localPath, durationSeconds);

  const characters: SpeechTimingCharacter[] = [];
  let t = 0;
  const perChar = 1 / ARABIC_CHARS_PER_SECOND;
  for (const ch of text) {
    characters.push({ character: ch, startSeconds: t, endSeconds: t + perChar });
    t += perChar;
  }

  return {
    localPath,
    durationSeconds,
    characters,
    timing: "exact",
    modelId: "FIXTURE_MODEL",
    voiceId: "FIXTURE_VOICE",
    voiceSettings: null,
    outputFormat: "wav_silent_fixture",
    fixture: true,
  };
}

export function sampleSegments() {
  return SAMPLE_SCRIPT_SEGMENTS;
}
