/** One normalized shape across every stock video provider (InVideo, Pixabay, Coverr, Pexels). */
export interface UnifiedStockCandidate {
  provider: string;
  providerAssetId: string;
  sourcePageUrl?: string;
  title?: string;
  tags?: string[];
  previewUrl?: string;
  /** The real, usable download reference — a CDN URL for Pixabay/Coverr/Pexels, or the
   * provider's own stock id for InVideo (attached in-project via add_media's `stock` field). */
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
  | { kind: "rate_limited"; retryAfterSeconds?: number }
  | { kind: "zero_results" }
  | { kind: "no_suitable_candidates"; consideredCount: number }
  | { kind: "selected"; candidate: UnifiedStockCandidate; allCandidates: UnifiedStockCandidate[] };
