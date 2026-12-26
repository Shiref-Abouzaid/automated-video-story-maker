import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpeg, probeMedia } from "../util/ffmpeg.js";
import { RESOLUTIONS, type AspectRatio } from "./videoFormat.js";

const FONT = join(dirname(fileURLToPath(import.meta.url)), "../../assets/fonts/Tajawal-Black.ttf");
const RLM = "\u200F";

export interface ThumbnailText {
  headline: string;
  highlight: string; // the line holding these words is shown in yellow; "" for none
  position: "top" | "bottom";
}

/** Two balanced lines at the biggest size that fits, since a thumbnail is mostly seen tiny. */
export function layoutHeadline(headline: string, aspect: AspectRatio): { lines: string[][]; size: number } {
  const words = headline.split(/\s+/).filter(Boolean);
  let lines = [words];
  if (words.length > 1 && headline.length > 9) {
    let best = Infinity;
    for (let i = 1; i < words.length; i++) {
      const pair = [words.slice(0, i), words.slice(i)];
      const longest = Math.max(...pair.map((l) => l.join(" ").length));
      if (longest < best) [best, lines] = [longest, pair];
    }
  }
  const { widthPx, heightPx } = RESOLUTIONS[aspect];
  const longest = Math.max(...lines.map((l) => l.join(" ").length), 1);
  const byWidth = (widthPx * 0.88) / (longest * 0.36); // average width of a Tajawal Black letter
  return { lines, size: Math.round(Math.min(byWidth, heightPx * (aspect === "9:16" ? 0.13 : 0.24))) };
}

export function thumbnailAss(text: ThumbnailText, aspect: AspectRatio): string {
  const { widthPx, heightPx } = RESOLUTIONS[aspect];
  const { lines, size } = layoutHeadline(text.headline.replace(/[{}\\]/g, ""), aspect);
  const bare = (w: string) => w.replace(/[^\p{L}\p{N}]/gu, "");
  const marked = new Set(text.highlight.split(/\s+/).map(bare).filter(Boolean));
  // Whole lines only: a color change inside an Arabic line makes libass put its words in the wrong order.
  const body = lines.map((line) => `{\\c${line.some((w) => [...marked].some((m) => bare(w).endsWith(m))) && lines.length > 1 ? "&H00D7FF&" : "&HFFFFFF&"}}${RLM}${line.join(" ")}${RLM}`).join("\\N");
  const marginV = Math.round(heightPx * (aspect === "9:16" ? (text.position === "top" ? 0.12 : 0.17) : 0.06));
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${widthPx}`,
    `PlayResY: ${heightPx}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: H,Tajawal Black,${size},&H00FFFFFF,&H00000000,&H64000000,0,1,${Math.round(size * 0.07)},${Math.round(size * 0.05)},${text.position === "top" ? 8 : 2},20,20,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    `Dialogue: 0,0:00:00.00,0:00:10.00,H,,0,0,0,,${body}`,
    "",
  ].join("\n");
}

/** Lays the headline over one picture and saves a JPEG sized for the video's own shape. */
export async function composeThumbnail(picture: string, text: ThumbnailText, aspect: AspectRatio, workDir: string, output: string): Promise<void> {
  if (!existsSync(picture)) throw new Error("الصورة المختارة للثمبنيل مش موجودة");
  mkdirSync(workDir, { recursive: true });
  const { widthPx: w, heightPx: h } = RESOLUTIONS[aspect];
  const info = await probeMedia(picture);
  const ratio = info.widthPx / info.heightPx / (w / h);
  // Filling the frame has the most impact, unless it would throw away over two thirds of the picture.
  const fills = Math.max(ratio, 1 / ratio) <= 3.3;
  const picked = fills
    ? `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h},setsar=1[p]`
    : `[0:v]split[a][b];[a]scale=${w / 4}:${h / 4}:force_original_aspect_ratio=increase,crop=${w / 4}:${h / 4},gblur=sigma=12,scale=${w}:${h},setsar=1[bg];` +
      `[b]scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2[p]`;
  // Darken only the end that carries the words, so the picture keeps its punch.
  const depth = text.position === "top" ? "(1-Y/H)" : "(Y/H)";
  const shade = `color=black:s=${w / 8}x${h / 8}:d=1,format=rgba,geq=r=0:g=0:b=0:a='235*pow(max(0\\,(${depth}-0.35)/0.65)\\,1.1)',scale=${w}:${h}[s]`;
  copyFileSync(FONT, join(workDir, "Tajawal-Black.ttf"));
  writeFileSync(join(workDir, "thumb.ass"), thumbnailAss(text, aspect), "utf8");
  await ffmpeg(
    [
      "-i", resolve(picture),
      "-filter_complex", `${picked};${shade};[p]eq=contrast=1.12:saturation=1.25,unsharp=5:5:0.6[q];[q][s]overlay=format=auto,ass=thumb.ass:fontsdir=.,format=yuvj420p`,
      "-frames:v", "1", "-update", "1", "-q:v", "2",
      "thumb.jpg",
    ],
    workDir
  );
  renameSync(join(workDir, "thumb.jpg"), output);
}
