import { describe, it, expect } from "vitest";
import { numberToEgyptianArabicWords, findRawDigitRuns } from "../src/util/numbers.js";
import { validateScript } from "../src/workflow/scriptValidation.js";

describe("numberToEgyptianArabicWords", () => {
  it("spells out 1943 exactly as the owner's example", () => {
    expect(numberToEgyptianArabicWords(1943)).toBe("ألف وتسعمية وتلاتة وأربعين");
  });

  it("spells out 1919 preserving the correct value (900s, not 1000s)", () => {
    // The owner's own example dropped "وتسعمية" for 1919, which would misstate the year
    // by 900 — the rule itself requires preserving the number's correct value, so the full
    // hundreds component is kept here.
    expect(numberToEgyptianArabicWords(1919)).toBe("ألف وتسعمية وتسعتاشر");
  });

  it("handles small numbers and teens", () => {
    expect(numberToEgyptianArabicWords(0)).toBe("صفر");
    expect(numberToEgyptianArabicWords(7)).toBe("سبعة");
    expect(numberToEgyptianArabicWords(15)).toBe("خمستاشر");
    expect(numberToEgyptianArabicWords(21)).toBe("واحد وعشرين");
  });

  it("rejects negative or non-integer input", () => {
    expect(() => numberToEgyptianArabicWords(-1)).toThrow();
    expect(() => numberToEgyptianArabicWords(1.5)).toThrow();
  });
});

describe("findRawDigitRuns", () => {
  it("finds Western and Arabic-Indic digit runs", () => {
    expect(findRawDigitRuns("سنة 1943 كانت صعبة")).toEqual(["1943"]);
    expect(findRawDigitRuns("سنة ١٩١٩ كانت صعبة")).toEqual(["١٩١٩"]);
  });

  it("finds nothing in fully spelled-out text", () => {
    expect(findRawDigitRuns("ألف وتسعمية وتلاتة وأربعين")).toEqual([]);
  });
});

describe("validateScript opening style", () => {
  it("passes a script that opens immediately in second person", () => {
    const result = validateScript([{ index: 0, text: "إنت ديزموند دوس، مسعف في الجيش الأمريكي." }]);
    expect(result.ok).toBe(true);
  });

  it("rejects a 'you've surely heard the story' preamble", () => {
    const result = validateScript([{ index: 0, text: "إنت أكيد سمعت القصة دي قبل كده." }]);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.kind === "forbidden_opening")).toBe(true);
  });

  it("rejects an opening with no second-person hook at all", () => {
    const result = validateScript([{ index: 0, text: "في سنة من السنين كان فيه راجل عايش في قرية صغيرة." }]);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.kind === "missing_second_person_opening")).toBe(true);
  });

  it("accepts the way the owner opens his own episodes", async () => {
    const { OWNER_STYLE_SAMPLES } = await import("../src/workflow/styleSamples.js");
    const opening = OWNER_STYLE_SAMPLES[0]!.split("\n")[0]!;
    expect(opening).not.toContain("إنت ");
    expect(validateScript([{ index: 0, text: opening }]).ok).toBe(true);
  });

  it("does not false-match the unrelated word كانت as a second-person opening", () => {
    const result = validateScript([{ index: 0, text: "كانت الحرب في أوجها لما حصل اللي حصل." }]);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.kind === "missing_second_person_opening")).toBe(true);
  });

  it("flags raw digits anywhere in the script", () => {
    const result = validateScript([
      { index: 0, text: "إنت واقف في سنة 1943 وسط المعركة." },
    ]);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.kind === "raw_digits")).toBe(true);
  });

  it("passes a fully compliant script", () => {
    const result = validateScript([
      { index: 0, text: "إنت ديزموند دوس سنة ألف وتسعمية وتلاتة وأربعين." },
      { index: 1, text: "بتحاول تساعد زمايلك وسط النار." },
    ]);
    expect(result.ok).toBe(true);
  });
});
