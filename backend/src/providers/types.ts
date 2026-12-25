export type ProviderConnectionState =
  | "missing" // no credentials configured
  | "configured_untested"
  | "connected"
  | "unauthorized"
  | "quota_limited"
  | "unsupported"
  | "error";

export interface ProviderStatusReport {
  provider: string;
  state: ProviderConnectionState;
  lastCheckedAt: string | null;
  lastError: string | null;
  details: Record<string, unknown>;
}

export class ProviderError extends Error {
  constructor(
    public readonly provider: string,
    public readonly stage: string,
    message: string,
    public readonly retryable: boolean,
    public readonly requiredAction?: string
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

/** True when the adapter should serve labeled fixtures instead of calling the real provider. */
export function isFixtureMode(configured: boolean, runLive: boolean): boolean {
  return !configured || !runLive;
}
