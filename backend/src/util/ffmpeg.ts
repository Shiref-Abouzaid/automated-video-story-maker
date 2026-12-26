import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import ffmpegStatic from "ffmpeg-static";
import { env } from "../config/env.js";

/** FFMPEG_PATH if set, else the binary that `npm install` downloads, else whatever is on PATH. */
export function ffmpegBinary(): string {
  if (env.FFMPEG_PATH) return env.FFMPEG_PATH;
  const bundled = ffmpegStatic as unknown as string | null;
  return bundled && existsSync(bundled) ? bundled : "ffmpeg";
}

const running = new Map<ChildProcess, string>();

/** Kills FFmpeg work on any path containing this text, such as an episode id. */
export function killFfmpeg(pathPart: string): void {
  for (const [child, paths] of running) if (paths.includes(pathPart)) child.kill("SIGKILL");
}

function run(args: string[], cwd?: string): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinary(), ["-hide_banner", "-nostdin", ...args], { cwd, windowsHide: true });
    running.set(child, [cwd ?? "", ...args].join("\n"));
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString("utf8")).slice(-20_000);
    });
    child.stdout.resume();
    child.on("error", (err: NodeJS.ErrnoException) => {
      running.delete(child);
      reject(
        err.code === "ENOENT"
          ? new Error("FFmpeg مش موجود. شغّل npm install تاني، أو نزّله وحط مساره في FFMPEG_PATH جوه backend/.env")
          : err
      );
    });
    child.on("close", (code) => {
      running.delete(child);
      resolve({ code: code ?? -1, stderr });
    });
  });
}

export async function ffmpeg(args: string[], cwd?: string): Promise<void> {
  const { code, stderr } = await run(["-v", "error", "-y", ...args], cwd);
  if (code !== 0) throw new Error(`FFmpeg failed (exit ${code}): ${stderr.trim().slice(-800)}`);
}

export interface MediaInfo {
  durationSeconds: number;
  widthPx: number; // 0 when the file has no video stream
  heightPx: number;
  hasAudio: boolean;
}

/** Reads what FFmpeg itself sees in the file, never what a provider claimed about it. */
export async function probeMedia(file: string): Promise<MediaInfo> {
  const { stderr } = await run(["-i", file]); // exits non-zero by design: no output was given
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (!d) throw new Error(`Not a readable media file: ${file}`);
  const v = /Stream #.*Video:.*?[ ,](\d{2,5})x(\d{2,5})/.exec(stderr);
  // Phone footage is often stored sideways with a rotation flag; FFmpeg applies it on decode.
  const rotated = /rotation of -?(90|270)/.test(stderr);
  const w = v ? Number(v[1]) : 0;
  const h = v ? Number(v[2]) : 0;
  return {
    durationSeconds: Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]),
    widthPx: rotated ? h : w,
    heightPx: rotated ? w : h,
    hasAudio: /Stream #.*Audio:/.test(stderr),
  };
}
