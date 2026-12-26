/** Plain JSON-Schema objects passed as Gemini's responseSchema (not zod instances). */

export const RESEARCH_EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    claims: {
      type: "array",
      items: {
        type: "object",
        properties: {
          claim: { type: "string" },
          category: { type: "string", enum: ["documented", "disputed", "dramatized_framing"] },
          sourceName: { type: "string" },
          sourceUrl: { type: "string" },
          sourceDate: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["claim", "category", "confidence"],
      },
    },
    sufficientForProduction: { type: "boolean" },
    gapNotes: { type: "string" },
  },
  required: ["claims", "sufficientForProduction"],
};

export const SCRIPT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    segments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          canonicalText: { type: "string" },
          visualIntent: {
            type: "string",
            description: "A short English description of what is literally visible on screen for this segment, not the narration or claim being made.",
          },
          searchTerms: {
            type: "array",
            items: { type: "string" },
            description:
              "2-4 separate stock-footage search queries, each exactly ONE or TWO English words, ordered from most specific to most general. " +
              "Each query must name a concrete visible subject or action (e.g. 'prison cell', 'fishing boat', 'ocean'), never the narration, a date, a " +
              "name, a place, a monetary amount, or words like 'fact', 'check', 'claim', 'story'. Never concatenate words into one long phrase.",
          },
          archiveQuery: {
            type: "string",
            description:
              "1-3 English searches for a real historical photo on Wikimedia Commons, separated by |, from exact to broad: the actual person, ship, place or event by name, then the same kind of thing from that time " +
              "(e.g. 'Poon Lim|life raft 1942|merchant ship sinking'). Empty string when a generic shot suits the line better.",
          },
        },
        required: ["canonicalText", "visualIntent", "searchTerms", "archiveQuery"],
      },
    },
    signatureLineIncluded: { type: "boolean" },
  },
  required: ["title", "segments"],
};
