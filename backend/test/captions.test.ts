import { describe, it, expect } from "vitest";
import { buildCues, toAss, toSrt } from "../src/workflow/captions.js";

const spread = (text: string, perChar = 0.1) => [...text].map((_, i) => ({ startSeconds: i * perChar, endSeconds: (i + 1) * perChar }));

describe("captions", () => {
  it("shows the original spelling while timing comes from the respelled spoken text", () => {
    const scenes = [
      { canonical_text: "اقرا التعليقات.", speech_text: "اقرا التعليئاااات.", startSeconds: 0, endSeconds: 1.8 },
      { canonical_text: "إنت وصلت", speech_text: "إنت وصلت", startSeconds: 1.9, endSeconds: 2.7 },
    ];
    const cues = buildCues(scenes, "9:16", spread(scenes.map((s) => s.speech_text).join(" ")));
    expect(cues.map((c) => c.text)).toEqual(["اقرا التعليقات", "إنت وصلت"]);
    expect(cues[1]!.startSeconds).toBeCloseTo((scenes[0]!.speech_text.length + 1) * 0.1, 5);
  });

  it("falls back to an even spread for old takes with no saved timings, inside the scene", () => {
    const cues = buildCues([{ canonical_text: "كلمة تانية وتالتة ورابعة وخامسة وسادسة وسابعة", speech_text: "x", startSeconds: 2, endSeconds: 6 }], "9:16");
    expect(cues.length).toBeGreaterThan(1);
    expect(cues[0]!.startSeconds).toBe(2);
    expect(cues.at(-1)!.endSeconds).toBeCloseTo(6, 5);
    for (const [i, c] of cues.entries()) if (i > 0) expect(c.startSeconds).toBeGreaterThanOrEqual(cues[i - 1]!.endSeconds - 1e-9);
  });

  it("hides vowel marks and pauses written for the voice", () => {
    const text = "الحكايات تِعيش سنين… والمخدّه مُزيفه";
    const cues = buildCues([{ canonical_text: text, speech_text: text, startSeconds: 0, endSeconds: 4 }], "9:16", spread(text));
    expect(cues.map((c) => c.text)).toEqual(["الحكايات تعيش سنين", "والمخده مزيفه"]);
  });

  it("writes valid timestamps", () => {
    const cue = [{ text: "إنت {مين}؟", startSeconds: 59.999, endSeconds: 3661.5 }];
    expect(toSrt(cue)).toContain("00:00:59,999 --> 01:01:01,500");
    expect(toAss(cue, "16:9")).toContain("Dialogue: 0,0:01:00.00,1:01:01.50,Main");
    expect(toAss(cue, "16:9").split("Dialogue")[1]).not.toContain("{");
  });
});
