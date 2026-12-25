import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFixtureMp4 } from "../src/fixtures/mp4.fixtures.js";
import { probeMp4 } from "../src/util/mp4probe.js";

const dir = mkdtempSync(join(tmpdir(), "mp4probe-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mp4 fixture write + probe round trip", () => {
  it("reads back exact 16:9 dimensions and duration", () => {
    const file = join(dir, "landscape.mp4");
    writeFixtureMp4(file, 1920, 1080, 15);
    const meta = probeMp4(file);
    expect(meta.widthPx).toBe(1920);
    expect(meta.heightPx).toBe(1080);
    expect(meta.durationSeconds).toBeCloseTo(15, 1);
  });

  it("reads back exact 9:16 dimensions and a different duration", () => {
    const file = join(dir, "portrait.mp4");
    writeFixtureMp4(file, 1080, 1920, 42);
    const meta = probeMp4(file);
    expect(meta.widthPx).toBe(1080);
    expect(meta.heightPx).toBe(1920);
    expect(meta.durationSeconds).toBeCloseTo(42, 1);
  });

  it("throws on a non-MP4 file instead of fabricating dimensions", () => {
    const file = join(dir, "not-a-video.txt");
    writeFileSync(file, "hello");
    expect(() => probeMp4(file)).toThrow();
  });
});
