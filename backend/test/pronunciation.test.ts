import { describe, it, expect } from "vitest";
import { applyPronunciationDictionary } from "../src/util/pronunciation.js";

describe("pronunciation dictionary", () => {
  it("substitutes only whole-word matches, leaving canonical text untouched by the caller", () => {
    const canonical = "التعليقات كتير النهاردة";
    const speech = applyPronunciationDictionary(canonical, [{ word: "التعليقات", alias: "التعليئات" }]);
    expect(speech).toBe("التعليئات كتير النهاردة");
    expect(canonical).toBe("التعليقات كتير النهاردة"); // caller's canonical string is never mutated
  });

  it("does not touch longer words that merely contain the entry", () => {
    expect(applyPronunciationDictionary("قال إنها قالت، قال!", [{ word: "قال", alias: "آل" }])).toBe("آل إنها قالت، آل!");
  });

  it("never applies a blanket substitution across every occurrence of the letter ق globally", () => {
    const canonical = "قال له قبل ما يروح للسوق";
    // No dictionary entry targets the letter itself, only whole words would ever be entered.
    const speech = applyPronunciationDictionary(canonical, []);
    expect(speech).toBe(canonical);
  });

  it("leaves text unchanged when no entries match", () => {
    const canonical = "حدوتة تانية خالص";
    expect(applyPronunciationDictionary(canonical, [{ word: "مش موجودة", alias: "x" }])).toBe(canonical);
  });
});
