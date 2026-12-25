import { readFileSync } from "node:fs";

/**
 * Minimal, dependency-free ISO-BMFF (MP4) box reader. No ffmpeg/ffprobe binary is installed
 * on this machine, and this app must still verify an exported file's real dimensions and
 * duration before calling a job successful — so this reads the standard `mvhd`/`tkhd` boxes
 * directly (ISO/IEC 14496-12) instead of trusting whatever a provider claims.
 */

const CONTAINER_TYPES = new Set(["moov", "trak", "mdia", "minf", "stbl", "udta", "edts", "mvex"]);

interface Box {
  type: string;
  payloadStart: number;
  payloadEnd: number;
}

function readBoxes(buf: Buffer, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    let size = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      const high = buf.readUInt32BE(offset + 8);
      const low = buf.readUInt32BE(offset + 12);
      size = high * 2 ** 32 + low;
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) break;
    boxes.push({ type, payloadStart: offset + headerSize, payloadEnd: offset + size });
    offset += size;
  }
  return boxes;
}

function findBox(buf: Buffer, type: string, start: number, end: number): Box | undefined {
  for (const box of readBoxes(buf, start, end)) {
    if (box.type === type) return box;
    if (CONTAINER_TYPES.has(box.type)) {
      const found = findBox(buf, type, box.payloadStart, box.payloadEnd);
      if (found) return found;
    }
  }
  return undefined;
}

export interface Mp4Metadata {
  widthPx: number;
  heightPx: number;
  durationSeconds: number;
}

export function probeMp4(filePath: string): Mp4Metadata {
  const buf = readFileSync(filePath);
  const mvhd = findBox(buf, "mvhd", 0, buf.length);
  if (!mvhd) throw new Error(`mvhd box not found in ${filePath} — not a valid ISO-BMFF/MP4 file`);
  const mvhdVersion = buf.readUInt8(mvhd.payloadStart);
  let timescale: number;
  let duration: number;
  if (mvhdVersion === 1) {
    timescale = buf.readUInt32BE(mvhd.payloadStart + 20);
    duration = Number(buf.readBigUInt64BE(mvhd.payloadStart + 24));
  } else {
    timescale = buf.readUInt32BE(mvhd.payloadStart + 12);
    duration = buf.readUInt32BE(mvhd.payloadStart + 16);
  }
  if (timescale <= 0) throw new Error(`mvhd in ${filePath} has an invalid timescale (${timescale})`);

  const tkhd = findBox(buf, "tkhd", 0, buf.length);
  if (!tkhd) throw new Error(`tkhd box not found in ${filePath} — not a valid ISO-BMFF/MP4 file`);
  const tkhdVersion = buf.readUInt8(tkhd.payloadStart);
  const widthOffset = tkhdVersion === 1 ? tkhd.payloadStart + 88 : tkhd.payloadStart + 76;
  const widthFixed = buf.readUInt32BE(widthOffset);
  const heightFixed = buf.readUInt32BE(widthOffset + 4);

  return {
    widthPx: widthFixed >>> 16,
    heightPx: heightFixed >>> 16,
    durationSeconds: duration / timescale,
  };
}
