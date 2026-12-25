import type { Citation } from "../providers/gemini.js";

export function groundedResearchFixture(query: string): { text: string; citations: Citation[] } {
  return {
    text:
      `[FIXTURE — no GEMINI_API_KEY configured, this is not a live grounded search result] ` +
      `Placeholder research summary for query: "${query}". In live mode this would contain ` +
      `Gemini's grounded answer text with inline citation markers.`,
    citations: [
      { url: "https://example.org/fixture-source-1", title: "Fixture primary source" },
      { url: "https://example.org/fixture-source-2", title: "Fixture independent source" },
    ],
  };
}

export function narrationFixture(): unknown {
  return {
    title: "فيلم تجريبي: الصياد اللي تاه في الضباب",
    segments: [
      { canonical: "إنت صاحي من الفجر، والمركب بتتحرك هادي في وسط البحر.", visualIntent: "fishing boat at dawn, calm sea" },
      { canonical: "بتبص حواليك فجأة تلاقي الضباب غطى كل حاجة، ومش قادر تشوف الشط خالص.", visualIntent: "thick fog over water" },
    ],
    note: "FIXTURE output — not a live Gemini generation",
  };
}

export function visionInspectionFixture(): unknown {
  return {
    relevant: true,
    matchesEra: true,
    matchesEnvironment: true,
    concerns: [],
    note: "FIXTURE output — not a live Gemini vision inspection",
  };
}
