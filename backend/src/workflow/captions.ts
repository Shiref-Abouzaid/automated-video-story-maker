import type { AspectRatio } from "./videoFormat.js";
import { RESOLUTIONS } from "./videoFormat.js";

export interface CaptionScene {
  canonical_text: string;
  speech_text: string;
  startSeconds: number;
  endSeconds: number;
}

export interface CaptionCue {
  text: string;
  startSeconds: number;
  endSeconds: number;
}

interface TimedChar {
  startSeconds: number;
  endSeconds: number;
}

interface TimedWord {
  text: string;
  start: number;
  end: number;
}

const VOWEL_MARKS = /[\u064B-\u0652\u0670]/gu; // written for the voice; plain spelling reads better on screen

/**
 * Times each on-screen word. Captions always show the original spelling; when a word was
 * respelled for the voice, its timing still comes from the matching spoken word. Takes made
 * before character timings were saved fall back to spreading words evenly across the scene.
 */
function timeWords(scene: CaptionScene, chars: TimedChar[] | undefined, offset: number): TimedWord[] {
  const words = scene.canonical_text.split(/\s+/).filter(Boolean);
  const spoken = [...scene.speech_text.matchAll(/\S+/g)];
  if (chars && spoken.length === words.length) {
    const timed = words.map((text, i) => {
      const at = offset + spoken[i]!.index;
      return { text, start: chars[at]?.startSeconds, end: chars[at + spoken[i]![0].length - 1]?.endSeconds };
    });
    if (timed.every((w) => w.start !== undefined && w.end !== undefined)) return timed as TimedWord[];
  }
  const total = words.reduce((n, w) => n + w.length + 1, 0);
  const span = scene.endSeconds - scene.startSeconds;
  let done = 0;
  return words.map((text) => {
    const start = scene.startSeconds + (done / total) * span;
    done += text.length + 1;
    return { text, start, end: scene.startSeconds + (done / total) * span };
  });
}

export function buildCues(scenes: CaptionScene[], aspect: AspectRatio, chars?: TimedChar[]): CaptionCue[] {
  const maxChars = aspect === "9:16" ? 24 : 42;
  const maxWords = aspect === "9:16" ? 5 : 8;
  const cues: CaptionCue[] = [];
  let offset = 0;
  for (const scene of scenes) {
    let line: TimedWord[] = [];
    const flush = () => {
      if (line.length === 0) return;
      const text = line.map((w) => w.text).join(" ").replace(VOWEL_MARKS, "").replace(/[.,،؛;:…]+$/u, "");
      if (text) cues.push({ text, startSeconds: line[0]!.start, endSeconds: line[line.length - 1]!.end });
      line = [];
    };
    for (const word of timeWords(scene, chars, offset)) {
      const length = line.reduce((n, w) => n + w.text.length + 1, 0) + word.text.length;
      if (line.length >= maxWords || (line.length > 0 && length > maxChars)) flush();
      line.push(word);
      if (/[.،؛؟!?…]$/u.test(word.text)) flush();
    }
    flush();
    offset += scene.speech_text.length + 1; // scenes are joined by one space in the spoken text
  }
  // Hold each line until the next one starts, so captions don't flicker in short pauses.
  cues.forEach((cue, i) => {
    const next = cues[i + 1];
    if (next && next.startSeconds - cue.endSeconds < 0.6) cue.endSeconds = next.startSeconds;
  });
  return cues;
}

function stamp(seconds: number, decimals: 2 | 3, separator: string, hourDigits: number): string {
  const unit = 10 ** decimals;
  const t = Math.max(0, Math.round(seconds * unit));
  const s = Math.floor(t / unit);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(Math.floor(s / 3600), hourDigits)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${separator}${pad(t % unit, decimals)}`;
}

const RLM = "\u200F"; // keeps ؟ and ! on the correct (left) side of an Arabic line

export function toAss(cues: CaptionCue[], aspect: AspectRatio): string {
  const { widthPx, heightPx } = RESOLUTIONS[aspect];
  const [size, marginV] = aspect === "9:16" ? [108, 470] : [72, 90];
  const lines = cues.map((c) => {
    const text = c.text.replace(/[{}\\]/g, "");
    return `Dialogue: 0,${stamp(c.startSeconds, 2, ".", 1)},${stamp(c.endSeconds, 2, ".", 1)},Main,,0,0,0,,${RLM}${text}${RLM}`;
  });
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${widthPx}`,
    `PlayResY: ${heightPx}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Main,Tajawal,${size},&H00FFFFFF,&H00000000,&H80000000,1,1,5,2,2,70,70,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...lines,
    "",
  ].join("\n");
}

export function toSrt(cues: CaptionCue[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${stamp(c.startSeconds, 3, ",", 2)} --> ${stamp(c.endSeconds, 3, ",", 2)}\n${c.text}\n`)
    .join("\n");
}
