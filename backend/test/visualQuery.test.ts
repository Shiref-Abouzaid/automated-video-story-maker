import { describe, it, expect } from "vitest";
import { deriveBoundedQueries } from "../src/util/visualQuery.js";

describe("deriveBoundedQueries — enforces 1-2 English words per query, derived not truncated", () => {
  it("every query is one or two words, never more", () => {
    const queries = deriveBoundedQueries({
      visualIntent: "A lone fisherman stranded on a small wooden boat in rough ocean waves at night",
      canonicalText: "In nineteen forty three, a fisherman named John paid three hundred dollars for the boat.",
      searchTermsHint: ["fisherman stranded at sea in a small wooden boat"],
    });
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.split(" ").length).toBeLessThanOrEqual(2);
      expect(q.split(" ").length).toBeGreaterThanOrEqual(1);
    }
  });

  it("drops dates, money amounts, and fact-check/meta words even when they appear first", () => {
    const queries = deriveBoundedQueries({
      visualIntent: "",
      canonicalText: "",
      searchTermsHint: ["1943 claim fact check viral story", "three hundred dollars paid for a boat"],
    });
    const joined = queries.join(" ");
    expect(joined).not.toMatch(/1943|claim|fact|check|viral|story|dollars|paid|hundred/);
  });

  it("never returns a query built by simply truncating a long sentence to its first two words", () => {
    // first two raw words are "the" (stopword) and "complete" — truncation would wrongly
    // keep neither correctly; the real content word here is "escape".
    const queries = deriveBoundedQueries({ visualIntent: "the complete rooftop escape sequence", canonicalText: "" });
    expect(queries.some((q) => q.includes("complete"))).toBe(false);
  });

  it("falls back from hints to visualIntent to canonicalText only when earlier sources yield nothing usable", () => {
    const fromHint = deriveBoundedQueries({ visualIntent: "ignored", canonicalText: "ignored too", searchTermsHint: ["ocean waves"] });
    expect(fromHint[0]).toBe("ocean waves");

    const fromVisualIntent = deriveBoundedQueries({ visualIntent: "prison rooftop", canonicalText: "ignored", searchTermsHint: ["1943", "fact check"] });
    expect(fromVisualIntent).toContain("prison rooftop");

    const fromCanonicalText = deriveBoundedQueries({ visualIntent: "", canonicalText: "a small fishing boat at sea" });
    expect(fromCanonicalText.length).toBeGreaterThan(0);
  });

  it("is bounded — never returns more than the requested maximum", () => {
    const queries = deriveBoundedQueries(
      { visualIntent: "", canonicalText: "", searchTermsHint: ["prison rooftop", "ocean waves", "fishing boat", "ancient temple", "burning forest"] },
      4
    );
    expect(queries.length).toBeLessThanOrEqual(4);
  });

  it("returns an empty list rather than fabricating a query when there is truly no usable content word", () => {
    const queries = deriveBoundedQueries({ visualIntent: "", canonicalText: "the of and or is was" });
    expect(queries).toEqual([]);
  });
});
