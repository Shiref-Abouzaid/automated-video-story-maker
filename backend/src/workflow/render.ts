import type Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { env } from "../config/env.js";
import { getAsset, listScenes } from "../db/repo.js";
import { ffmpeg, probeMedia } from "../util/ffmpeg.js";
import { buildCues, toAss, toSrt } from "./captions.js";
import { emitJobEvent } from "./events.js";
import { narrationAudioPath, readTake } from "./voice.js";
import { RESOLUTIONS, type AspectRatio } from "./videoFormat.js";

const FPS = 30;
const TAIL_SECONDS = 0.4; // a short breath after the last word
const FONT = join(dirname(fileURLToPath(import.meta.url)), "../../assets/fonts/Tajawal-Bold.ttf");

interface Shot {
  file: string;
  still: boolean;
  frames: number;
}

/**
 * A slow zoom over a photo. The whole photo stays visible over a dim blurred copy of itself, since
 * filling a vertical frame from an old landscape photo would cut people out of it. Zooming happens
 * at double size because FFmpeg moves whole pixels, which would shake at normal size.
 */
export function stillFilter(w: number, h: number, frames: number, zoomOut: boolean): string {
  const [W, H] = [w * 2, h * 2];
  const zoom = zoomOut ? `1.12-0.12*on/${frames}` : `1+0.12*on/${frames}`;
  return (
    `[0:v]split[a][b];` +
    `[a]scale=${w / 4}:${h / 4}:force_original_aspect_ratio=increase,crop=${w / 4}:${h / 4},gblur=sigma=12,eq=brightness=-0.12,scale=${W}:${H},setsar=1[bg];` +
    `[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg];` +
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,` +
    `zoompan=z='${zoom}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${frames}:s=${w}x${h}:fps=${FPS},setsar=1,format=yuv420p`
  );
}

/**
 * Assembles one MP4 on this machine: every scene's clip is cropped to fill the frame, muted,
 * and held on screen until the next scene's first word; then the narration and Arabic captions
 * go on top. `window` limits the result to some scenes (used for Shorts).
 */
export async function renderVideo(
  db: Database.Database,
  episodeId: string,
  aspect: AspectRatio,
  opts: { name?: string; window?: { from: number; to: number } } = {}
): Promise<{ localPath: string; durationSeconds: number }> {
  const all = listScenes(db, episodeId);
  const take = readTake(episodeId);
  const audio = resolve(narrationAudioPath(episodeId));
  if (!existsSync(audio)) throw new Error(`ملف الصوت مش موجود: ${audio}`);
  const audioSeconds = (await probeMedia(audio)).durationSeconds;
  if (all.length === 0) throw new Error("الحلقة مفيهاش مشاهد");

  const from = opts.window?.from ?? 0;
  const to = opts.window?.to ?? all.length;
  const startOf = (i: number) => (i <= 0 ? 0 : i >= all.length ? audioSeconds + TAIL_SECONDS : (all[i]!.start_ms ?? NaN) / 1000);
  const windowStart = startOf(from);
  const windowSeconds = startOf(to) - windowStart;
  if (!(windowSeconds > 0)) throw new Error("توقيتات المشاهد ناقصة أو غلط، فمينفعش نركّب الفيديو");

  // Counting in whole frames from the start keeps picture and voice from drifting apart.
  const frameAt = (i: number) => Math.round((startOf(i) - windowStart) * FPS);
  const shots: Shot[] = [];
  for (let i = from; i < to; i++) {
    const asset = all[i]!.asset_id ? getAsset(db, all[i]!.asset_id!) : undefined;
    if (!asset?.local_path || !existsSync(asset.local_path)) throw new Error(`مشهد ${i + 1} مالوش لقطة محفوظة على الجهاز`);
    const frames = frameAt(i + 1) - frameAt(i);
    if (!(frames > 0)) throw new Error(`توقيت مشهد ${i + 1} غلط`);
    shots.push({ file: resolve(asset.local_path), still: asset.kind === "image", frames });
  }

  const { widthPx: w, heightPx: h } = RESOLUTIONS[aspect];
  const work = resolve(env.DATA_DIR, "episodes", episodeId, "render");
  mkdirSync(work, { recursive: true });

  // Prepared shots are cached by content, so swapping one scene re-encodes only that scene.
  const parts: string[] = [];
  for (const [n, shot] of shots.entries()) {
    const key = createHash("sha1").update(`${shot.file}|${shot.frames}|${w}x${h}`).digest("hex").slice(0, 16);
    const part = `shot-${key}.mp4`;
    parts.push(part);
    if (!existsSync(join(work, part))) {
      await ffmpeg(
        [
          ...(shot.still
            ? ["-i", shot.file, "-filter_complex", stillFilter(w, h, shot.frames, n % 2 === 1)]
            : ["-stream_loop", "-1", "-i", shot.file, "-vf", `fps=${FPS},scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p`]),
          "-frames:v", String(shot.frames),
          "-an", "-map_metadata", "-1", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-video_track_timescale", "15360",
          `tmp-${part}`,
        ],
        work
      );
      renameSync(join(work, `tmp-${part}`), join(work, part));
    }
    emitJobEvent(db, { episodeId, stage: "EDIT", type: "progress", message: `جهّزت لقطة ${n + 1} من ${shots.length}`, progressPct: Math.round(((n + 1) / shots.length) * 60) });
  }

  const cues = buildCues(
    all.map((s, i) => ({
      canonical_text: s.canonical_text,
      speech_text: s.speech_text,
      startSeconds: (s.start_ms ?? 0) / 1000,
      endSeconds: s.end_ms !== null ? s.end_ms / 1000 : startOf(i + 1),
    })),
    aspect,
    take?.characters
  )
    .filter((c) => c.startSeconds >= windowStart - 0.01 && c.startSeconds < windowStart + windowSeconds)
    .map((c) => ({
      ...c,
      startSeconds: Math.max(0, c.startSeconds - windowStart),
      endSeconds: Math.min(windowSeconds, c.endSeconds - windowStart),
    }));

  const exportsDir = resolve(env.DATA_DIR, "exports");
  mkdirSync(exportsDir, { recursive: true });
  const base = `${episodeId}-${opts.name ?? aspect.replace(":", "x")}`;
  // Relative names only: FFmpeg's filter syntax breaks on Windows drive letters and backslashes.
  copyFileSync(FONT, join(work, "Tajawal-Bold.ttf"));
  writeFileSync(join(work, "captions.ass"), toAss(cues, aspect), "utf8");
  writeFileSync(join(work, "shots.txt"), parts.map((p) => `file '${p}'`).join("\n"), "utf8");
  await ffmpeg(
    [
      "-f", "concat", "-safe", "0", "-i", "shots.txt",
      "-ss", windowStart.toFixed(3), "-i", audio,
      "-map", "0:v", "-map", "1:a",
      "-vf", "ass=captions.ass:fontsdir=.",
      "-af", "apad", "-t", windowSeconds.toFixed(3),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart",
      "final.mp4",
    ],
    work
  );

  const made = await probeMedia(join(work, "final.mp4"));
  if (made.widthPx !== w || made.heightPx !== h || !made.hasAudio || Math.abs(made.durationSeconds - windowSeconds) > 0.5) {
    throw new Error(`الفيديو الناتج مش مطابق: ${JSON.stringify(made)}، والمطلوب ${w}x${h} ومدة ${windowSeconds.toFixed(1)} ثانية`);
  }
  const localPath = join(exportsDir, `${base}.mp4`);
  rmSync(localPath, { force: true });
  renameSync(join(work, "final.mp4"), localPath);
  writeFileSync(join(exportsDir, `${base}.srt`), toSrt(cues), "utf8");

  if (!opts.window) {
    for (const f of readdirSync(work)) if (f.startsWith("shot-") && !parts.includes(f)) rmSync(join(work, f), { force: true });
  }
  emitJobEvent(db, {
    episodeId,
    stage: opts.window ? "SHORTS" : "EDIT",
    type: "progress",
    message: `الفيديو جاهز: ${w}×${h}، ${made.durationSeconds.toFixed(1)} ثانية، ${shots.length} لقطة`,
    progressPct: 100,
    data: { localPath, ...made },
  });
  return { localPath, durationSeconds: made.durationSeconds };
}

/** Splits a long episode into up to `count` runs of whole scenes, each at most `maxSeconds`. */
export function shortWindows(startsMs: number[], totalMs: number, count: number, maxSeconds = 60): { from: number; to: number }[] {
  const endOf = (i: number) => startsMs[i + 1] ?? totalMs;
  const windows: { from: number; to: number }[] = [];
  let next = 0;
  for (let n = 0; n < count && next < startsMs.length; n++) {
    const wanted = (totalMs * n) / count;
    let from = next;
    while (from + 1 < startsMs.length && startsMs[from]! < wanted) from++;
    let to = from + 1;
    while (to < startsMs.length && endOf(to) - startsMs[from]! <= maxSeconds * 1000) to++;
    windows.push({ from, to });
    next = to;
  }
  return windows;
}
