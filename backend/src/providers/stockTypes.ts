/** One normalized shape across every stock video provider (Pixabay, Coverr, Wikimedia). */
export interface UnifiedStockCandidate {
  provider: string;
  kind?: "video" | "image"; // video when absent
  providerAssetId: string;
  sourcePageUrl?: string;
  title?: string;
  tags?: string[];
  previewUrl?: string; // a still picture, for judging the clip without downloading it
  /** The full-quality file's URL, never a preview. */
  downloadRef: string;
  widthPx: number;
  heightPx: number;
  durationSeconds: number;
  license: string;
  attribution?: string;
}

/**
 * Every distinct state a provider search attempt can end in — kept apart so a caller can tell
 * "this provider is broken" from "this provider genuinely has nothing suitable", and never
 * silently collapse the former into the latter.
 */
export type StockSearchOutcome =
  | { kind: "not_configured" }
  | { kind: "integration_error"; message: string; retryable: boolean }
  | { kind: "rate_limited"; retryAfterSeconds?: number; detail?: string }
  | { kind: "zero_results" }
  | { kind: "no_suitable_candidates"; consideredCount: number }
  | { kind: "selected"; candidate: UnifiedStockCandidate; allCandidates: UnifiedStockCandidate[] };
