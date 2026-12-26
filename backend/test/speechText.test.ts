import { beforeEach, describe, expect, it, vi } from "vitest";
import { noteMatches } from "../src/util/pronunciation.js";

const gemini = vi.hoisted(() => ({ isConfigured: vi.fn(() => true), extractStructured: vi.fn(), estimateResearchCost: () => ({ model: "m", estimatedUsd: 0.001, pricingSource: "s", pricingUnit: "u" }) }));
vi.mock("../src/providers/gemini.js", () => gemini);
const { toSpeech } = await import("../src/workflow/speechText.js");

const add = (db: import("better-sqlite3").Database, word: string, alias: string, notes: string | null) =>
  db.prepare("INSERT INTO pronunciation_dictionary (id, word, alias, notes) VALUES (?, ?, ?, ?)").run(word + alias, word, alias, notes);

beforeEach(() => {
  gemini.extractStructured.mockReset();
  gemini.isConfigured.mockReturnValue(true);
});

const WATER = "وتجمع مية المطر عشان ماتموتش.";
const HUNDRED = "وبعد مية وتلاتة وتلاتين يوم، قلبك بيدق.";

describe("pronunciation notes", () => {
  it("finds the word in its other spellings and behind prefixes, but not inside other words", () => {
    for (const w of ["مية", "ميّه،", "ومية", "بالمية", "المِيّة"]) expect(noteMatches("مية", w)).toBe(true);
    for (const w of ["أهمية", "كمية", "ميت", "يوم"]) expect(noteMatches("مية", w)).toBe(false);
  });

  it("changes the word where the meaning calls for it, and nothing else the model touched", async () => {
    gemini.extractStructured.mockResolvedValue({ data: { lines: [WATER, "وبعد مِيَّة وتلاتة وتلاتين يوم، ألبك بيدء."] } });
    await withTempDbAsync(async (db) => {
      add(db, "مية", "", "لو معناها 100 بتتنطق زي الماء");
      const { spoken, unresolved } = await toSpeech(db, [WATER, HUNDRED]);
      expect(spoken).toEqual([WATER, "وبعد مِيَّة وتلاتة وتلاتين يوم، قلبك بيدق."]);
      expect(unresolved).toBe(false);
    });
  });

  it("keeps the original line, and says so, when the words no longer line up", async () => {
    gemini.extractStructured.mockResolvedValue({ data: { lines: ["وبعد مِيَّة يوم"] } });
    await withTempDbAsync(async (db) => {
      add(db, "مية", "", "x");
      expect(await toSpeech(db, [HUNDRED])).toEqual({ spoken: [HUNDRED], unresolved: true });
    });
  });

  it("asks nothing when no noted word appears, and applies plain respellings directly", async () => {
    await withTempDbAsync(async (db) => {
      add(db, "مية", "", "x");
      add(db, "المخدة", "المخدّه", null);
      expect((await toSpeech(db, ["راسه على المخدة."])).spoken).toEqual(["راسه على المخدّه."]);
      expect(gemini.extractStructured).not.toHaveBeenCalled();
    });
  });
});

async function withTempDbAsync(fn: (db: import("better-sqlite3").Database) => Promise<void>) {
  const { createDb } = await import("../src/db/client.js");
  const db = createDb(":memory:");
  await fn(db);
  db.close();
}
