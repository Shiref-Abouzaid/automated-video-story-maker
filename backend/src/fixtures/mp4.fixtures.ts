import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * [FIXTURE] Writes a real, structurally-valid ISO-BMFF container whose `mvhd`/`tkhd` boxes
 * carry the exact target width/height/duration, so the real verification code in
 * mp4probe.ts can be exercised end-to-end without InVideo. `mdat` holds filler bytes only —
 * this is not a decodable/playable clip, the same honesty the ElevenLabs fixture already
 * applies to its silent WAV file. Never present this as a real export to the user.
 */
export function writeFixtureMp4(filePath: string, widthPx: number, heightPx: number, durationSeconds: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const timescale = 1000;
  const duration = Math.max(1, Math.round(durationSeconds * timescale));

  const ftyp = box("ftyp", Buffer.concat([ascii("isom"), u32(0), ascii("isom"), ascii("mp42")]));

  const mvhd = box("mvhd", (() => {
    const b = Buffer.alloc(100);
    b.writeUInt32BE(timescale, 12);
    b.writeUInt32BE(duration, 16);
    b.writeUInt32BE(0x00010000, 20); // rate = 1.0
    b.writeUInt16BE(0x0100, 24); // volume = 1.0
    writeIdentityMatrix(b, 36);
    b.writeUInt32BE(2, 96); // next_track_ID
    return b;
  })());

  const tkhd = box("tkhd", (() => {
    const b = Buffer.alloc(84);
    b.writeUInt8(0, 0);
    b.writeUIntBE(0x000007, 1, 3); // flags: enabled | in_movie | in_preview
    b.writeUInt32BE(1, 12); // track_ID
    b.writeUInt32BE(duration, 16);
    writeIdentityMatrix(b, 40);
    b.writeUInt32BE(widthPx << 16, 76);
    b.writeUInt32BE(heightPx << 16, 80);
    return b;
  })());

  const trak = box("trak", tkhd);
  const moov = box("moov", Buffer.concat([mvhd, trak]));
  const mdat = box("mdat", Buffer.from("[FIXTURE] no decodable video samples — container metadata only", "utf8"));

  writeFileSync(filePath, Buffer.concat([ftyp, moov, mdat]));
}

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.write(type, 4, 4, "ascii");
  return Buffer.concat([header, payload]);
}

function ascii(s: string): Buffer {
  return Buffer.from(s, "ascii");
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

/** Identity 3x3 matrix in 16.16/2.30 fixed point, as ISO-BMFF mvhd/tkhd both expect at the given offset. */
function writeIdentityMatrix(b: Buffer, offset: number): void {
  b.writeUInt32BE(0x00010000, offset); // a = 1.0
  b.writeUInt32BE(0x00010000, offset + 16); // e = 1.0
  b.writeUInt32BE(0x40000000, offset + 32); // w = 1.0 (2.30 fixed point)
}
