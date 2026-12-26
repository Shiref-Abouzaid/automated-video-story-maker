import { GoogleGenAI, MediaResolution, ThinkingLevel } from "@google/genai";
import { env } from "../config/env.js";
import { ProviderError, type ProviderStatusReport } from "./types.js";
import { estimateGeminiCostUsd, GEMINI_PRICING_SOURCE, GEMINI_PRICING_VERIFIED_AT } from "./pricing.js";
import * as fixtures from "../fixtures/gemini.fixtures.js";

export interface Citation {
  url: string;
  title?: string;
  startIndex?: number;
  endIndex?: number;
}

export interface GroundedResearchResult {
  text: string;
  citations: Citation[];
  fixture: boolean;
}

export interface GeminiCallEstimate {
  model: string;
  estimatedUsd: number;
  pricingSource: string;
  pricingUnit: string;
}

function client(): GoogleGenAI {
  if (!env.GEMINI_API_KEY) {
    throw new ProviderError("gemini", "auth", "GEMINI_API_KEY is not configured", false, "Set GEMINI_API_KEY in .env");
  }
  return new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
}

/** Gemini answers 503 when it's busy. Tries three times in total, then reports the real error. */
async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  for (const waitMs of [3_000, 10_000]) {
    try {
      return await call();
    } catch (err) {
      if (!/\b503\b|UNAVAILABLE|fetch failed/i.test(String(err))) throw err;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return call();
}

export function isConfigured(): boolean {
  return env.GEMINI_API_KEY.length > 0;
}

export async function checkConnection(): Promise<ProviderStatusReport> {
  if (!isConfigured()) {
    return { provider: "gemini", state: "missing", lastCheckedAt: null, lastError: null, details: {} };
  }
  try {
    const ai = client();
    const res = await ai.models.generateContent({
      model: env.GEMINI_RESEARCH_MODEL,
      contents: "Reply with exactly: ok",
    });
    const text = res.text ?? "";
    return {
      provider: "gemini",
      state: "connected",
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
      details: { model: env.GEMINI_RESEARCH_MODEL, sample: text.slice(0, 40) },
    };
  } catch (err) {
    return {
      provider: "gemini",
      state: /401|403|unauthoriz|permission/i.test(String(err)) ? "unauthorized" : "error",
      lastCheckedAt: new Date().toISOString(),
      lastError: String(err instanceof Error ? err.message : err),
      details: {},
    };
  }
}

export function estimateResearchCost(query: string): GeminiCallEstimate {
  const estimatedUsd = estimateGeminiCostUsd(env.GEMINI_RESEARCH_MODEL, query, 2000);
  return {
    model: env.GEMINI_RESEARCH_MODEL,
    estimatedUsd,
    pricingSource: GEMINI_PRICING_SOURCE,
    pricingUnit: `per-1M-tokens snapshot verified ${GEMINI_PRICING_VERIFIED_AT}; search grounding billed separately per request`,
  };
}

/**
 * Grounded web research. Kept separate from schema-constrained JSON extraction:
 * the Gemini docs available at implementation time (ai.google.dev/gemini-api/docs/google-search,
 * read 2026-12-25) do not confirm that the googleSearch tool and responseSchema/responseMimeType
 * can be combined in one call, so this returns free text + citation metadata only.
 */
export async function groundedResearch(query: string): Promise<GroundedResearchResult> {
  if (!isConfigured()) {
    return { ...fixtures.groundedResearchFixture(query), fixture: true };
  }
  const ai = client();
  const res = await withRetry(() => ai.models.generateContent({
    model: env.GEMINI_RESEARCH_MODEL,
    contents: query,
    config: { tools: [{ googleSearch: {} }] } as never,
  }));
  const text = res.text ?? "";
  const candidate = res.candidates?.[0] as
    | { groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[]; groundingSupports?: { segment?: { startIndex?: number; endIndex?: number }; groundingChunkIndices?: number[] }[] } }
    | undefined;
  const chunks = candidate?.groundingMetadata?.groundingChunks ?? [];
  const citations: Citation[] = chunks
    .map((c) => c.web)
    .filter((w): w is { uri?: string; title?: string } => Boolean(w?.uri))
    .map((w) => ({ url: w.uri as string, title: w.title }));
  return { text, citations, fixture: false };
}

/**
 * Validated structured extraction: a separate call with responseMimeType/responseSchema,
 * run over text already produced (e.g. by groundedResearch), not over a live search call.
 */
export async function extractStructured<T>(prompt: string, schema: object): Promise<{ data: T; fixture: boolean }> {
  if (!isConfigured()) {
    throw new ProviderError("gemini", "extract", "GEMINI_API_KEY is not configured", false, "Set GEMINI_API_KEY");
  }
  const ai = client();
  const res = await withRetry(() => ai.models.generateContent({
    model: env.GEMINI_WRITING_MODEL,
    contents: prompt,
    config: { responseMimeType: "application/json", responseSchema: schema } as never,
  }));
  const text = res.text ?? "{}";
  return { data: JSON.parse(text) as T, fixture: false };
}

export async function writeNarration(prompt: string, schema: object): Promise<{ data: unknown; fixture: boolean }> {
  if (!isConfigured()) {
    return { data: fixtures.narrationFixture(), fixture: true };
  }
  const ai = client();
  const res = await withRetry(() => ai.models.generateContent({
    model: env.GEMINI_WRITING_MODEL,
    contents: prompt,
    config: { responseMimeType: "application/json", responseSchema: schema } as never,
  }));
  return { data: JSON.parse(res.text ?? "{}"), fixture: false };
}

/** Judges several pictures in one call. Low resolution keeps it to a fraction of a cent. */
export async function reviewImages<T>(prompt: string, images: { label: string; mimeType: string; data: string }[], schema: object): Promise<{ data: T }> {
  const ai = client();
  const res = await withRetry(() => ai.models.generateContent({
    model: env.GEMINI_WRITING_MODEL,
    contents: [{ role: "user", parts: [{ text: prompt }, ...images.flatMap(({ label, mimeType, data }) => [{ text: label }, { inlineData: { mimeType, data } }])] }],
    config: { responseMimeType: "application/json", responseSchema: schema, mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } as never,
  }));
  return { data: JSON.parse(res.text ?? "{}") as T };
}
