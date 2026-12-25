import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg } from "../src/util/ffmpeg.js";

const convertWithTimestamps = vi.hoisted(() => vi.fn());
vi.mock("@elevenlabs/elevenlabs-js", () => ({
  ElevenLabsClient: class {
    voices = { getAll: async () => ({ voices: [{ voiceId: "mine", name: "Mine" }] }), settings: { get: async () => ({ stability: 0.5 }) } };
    textToSpeech = { convertWithTimestamps };
  },
}));

const dir = mkdtempSync(join(tmpdir(), "kym-voice-"));
afterEach(() => vi.unstubAllEnvs());

describe("a paid take is always usable", () => {
  for (const timing of ["exact", "estimated"] as const) {
    it(`${timing} timing covers every character of the text`, async () => {
      vi.stubEnv("ELEVENLABS_API_KEY", "k");
      vi.stubEnv("ELEVENLABS_VOICE_ID", "mine");
      vi.resetModules();
      await ffmpeg(["-f", "lavfi", "-i", "sine=d=2", join(dir, "in.mp3")]);
      const text = "إنت هنا";
      const alignment = { characters: [...text], characterStartTimesSeconds: [...text].map((_, i) => i / 10), characterEndTimesSeconds: [...text].map((_, i) => (i + 1) / 10) };
      convertWithTimestamps.mockResolvedValue({ audioBase64: readFileSync(join(dir, "in.mp3")).toString("base64"), alignment: timing === "exact" ? alignment : undefined });
      const { generateSpeechWithTiming } = await import("../src/providers/elevenlabs.js");
      const take = await generateSpeechWithTiming(text, dir, "take-1");
      expect(convertWithTimestamps.mock.lastCall![1].modelId).toBe("eleven_v4");
      expect(convertWithTimestamps.mock.lastCall![1].voiceSettings).toEqual({ stability: 0.5, similarityBoost: 0.75 });
      expect(take.timing).toBe(timing);
      expect(take.characters.map((c) => c.character).join("")).toBe(text);
      expect(take.durationSeconds).toBeCloseTo(2, 0);
      if (timing === "estimated") rmSync(dir, { recursive: true, force: true });
    });
  }
});
