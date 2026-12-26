/**
 * Hardcoded pricing snapshots. Each entry records where/when it was read from the
 * provider's own docs. Prices drift — re-verify against the live docs before trusting
 * these for anything beyond a rough pre-flight estimate, and prefer a provider-reported
 * dry run or usage figure when one is available.
 */

export interface PricingSnapshot {
  provider: string;
  item: string;
  unit: string;
  usdPerUnit: number;
  source: string;
  verifiedAt: string;
}

export const GEMINI_PRICING: Record<string, { inputPerMTokUsd: number; outputPerMTokUsd: number }> = {
  // Google doubles this on 2027-01-01 (read on aistudio.google.com/docs/pricing, 2026-12-26).
  "gemini-3.8-flash": Date.now() < Date.UTC(2027, 0, 1) ? { inputPerMTokUsd: 0.75, outputPerMTokUsd: 3.75 } : { inputPerMTokUsd: 1.5, outputPerMTokUsd: 7.5 },
  "gemini-3.6-flash": { inputPerMTokUsd: 0.75, outputPerMTokUsd: 3.75 },
  "gemini-3.5-flash-lite": { inputPerMTokUsd: 0.3, outputPerMTokUsd: 2.5 },
  "gemini-3.1-flash-lite": { inputPerMTokUsd: 0.25, outputPerMTokUsd: 1.5 },
};

export const GEMINI_PRICING_SOURCE = "https://ai.google.dev/gemini-api/docs/pricing";
export const GEMINI_PRICING_VERIFIED_AT = "2026-12-25";

/** Google Search grounding, Gemini 3+: 5,000 free requests/month, then $14 per 1,000. */
export const GEMINI_SEARCH_GROUNDING_USD_PER_1000 = 14;
export const GEMINI_SEARCH_GROUNDING_FREE_PER_MONTH = 5000;

/** Rough chars->tokens estimate for a pre-flight price. Not a substitute for provider usage metadata. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateGeminiCostUsd(model: string, inputText: string, estimatedOutputTokens: number): number {
  const pricing = GEMINI_PRICING[model];
  if (!pricing) {
    throw new Error(`No pricing snapshot for Gemini model "${model}" — re-verify at ${GEMINI_PRICING_SOURCE}`);
  }
  const inputTokens = estimateTokens(inputText);
  const inputCost = (inputTokens / 1_000_000) * pricing.inputPerMTokUsd;
  const outputCost = (estimatedOutputTokens / 1_000_000) * pricing.outputPerMTokUsd;
  return inputCost + outputCost;
}

/** ElevenLabs: billed per character of input text against the account's plan character quota. */
export const ELEVENLABS_PRICING_SOURCE = "https://elevenlabs.io/pricing";
export const ELEVENLABS_PRICING_VERIFIED_AT = "2026-12-25";
