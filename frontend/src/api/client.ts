const BASE = "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    // Only declare a JSON content-type when there actually is a body — sending it on a
    // bodyless request makes Fastify's JSON body parser expect a body and reject the
    // empty one (FST_ERR_CTP_EMPTY_JSON_BODY).
    headers: init?.body ? { "content-type": "application/json", ...(init?.headers ?? {}) } : (init?.headers ?? {}),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${body}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface Episode {
  id: string;
  candidate_id: string | null;
  seed_query: string | null;
  stage: string;
  status: string;
  target_seconds: number;
  aspect_ratio: "16:9" | "9:16" | null;
  shorts_count: number;
  script_json: string | null;
  script_hash: string | null;
  approved_at: string | null;
  budget_authorized_usd: number | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProviderStatus {
  provider: string;
  state: string;
  lastCheckedAt: string | null;
  lastError: string | null;
  details: Record<string, unknown>;
}

export interface ConnectionsResponse {
  gemini: ProviderStatus;
  youtube: ProviderStatus;
  elevenlabs: ProviderStatus;
  pexels: ProviderStatus;
  pixabay: ProviderStatus;
  coverr: ProviderStatus;
  invideo: ProviderStatus;
}

export interface StockTestSearchResult {
  provider: string;
  query: string;
  outcome: string;
  elapsedMs: number;
  resultCount: number;
  sample?: { id: string; preview?: string }[];
  detail?: string;
}

export interface BudgetSummary {
  monthKey: string;
  budgetUsd: number;
  safetyReserveUsd: number;
  committedCashUsd: number;
  pendingReservationsUsd: number;
  committedReservationsUsd: number;
  unresolvedUnknownUsageCount: number;
  remainingUsd: number;
  creditQuotas: Record<string, number>;
  stockQuotas: Record<string, number>;
  blocked: boolean;
  blockedReason?: string;
}

export const api = {
  listEpisodes: () => request<Episode[]>("/episodes"),
  getEpisode: (id: string) => request<Episode>(`/episodes/${id}`),
  createEpisode: (input: { seedQuery: string; targetDurationSeconds: number; aspectRatio: "16:9" | "9:16"; shortsCount?: number }) =>
    request<Episode>("/episodes", { method: "POST", body: JSON.stringify(input) }),
  completeScope: (id: string, input: { targetDurationSeconds?: number; aspectRatio?: "16:9" | "9:16" }) =>
    request<Episode>(`/episodes/${id}/scope`, { method: "PATCH", body: JSON.stringify(input) }),
  approveEpisode: (id: string, budgetAuthorizedUsd?: number) =>
    request<Episode>(`/episodes/${id}/approve`, { method: "POST", body: JSON.stringify({ budgetAuthorizedUsd }) }),
  cancelEpisode: (id: string) => request<Episode>(`/episodes/${id}/cancel`, { method: "POST" }),
  resumeEpisode: (id: string) => request<Episode>(`/episodes/${id}/resume`, { method: "POST" }),
  resumeExport: (id: string) => request<Episode>(`/episodes/${id}/resume-export`, { method: "POST" }),
  scenes: (id: string) => request<unknown[]>(`/episodes/${id}/scenes`),
  claims: (id: string) => request<unknown[]>(`/episodes/${id}/claims`),
  providerRequests: (id: string) => request<unknown[]>(`/episodes/${id}/provider-requests`),
  connections: () => request<ConnectionsResponse>("/connections"),
  invideoDeviceStart: () =>
    request<{ verificationUri: string; verificationUriComplete?: string; userCode: string; deviceCode: string; intervalSeconds: number; expiresInSeconds: number }>(
      "/connections/invideo/device-start",
      { method: "POST" }
    ),
  invideoDevicePoll: (deviceCode: string) =>
    request<{ status: string }>("/connections/invideo/device-poll", { method: "POST", body: JSON.stringify({ deviceCode }) }),
  elevenlabsVoices: () => request<{ voiceId: string; name: string }[]>("/connections/elevenlabs/voices"),
  testPixabaySearch: () => request<StockTestSearchResult>("/connections/pixabay/test-search"),
  testCoverrSearch: () => request<StockTestSearchResult>("/connections/coverr/test-search"),
  episodeCredits: (id: string) => request<{ text: string }>(`/episodes/${id}/credits`),
  budget: () => request<BudgetSummary>("/budget"),
  budgetLedger: () => request<unknown[]>("/budget/ledger"),
  discoverySearch: (q: string) =>
    request<{ results: { videoId: string; title: string; channelTitle: string; publishedAt: string; viewCount: number | null; url: string }[]; fixture: boolean }>(
      `/discovery/search?q=${encodeURIComponent(q)}`
    ),
  episodeFiles: (id: string) => request<{ path: string; url: string; sizeBytes: number }[]>(`/episodes/${id}/files`),
  readyEpisodes: () => request<Episode[]>("/episodes-ready"),
  pronunciation: () => request<unknown[]>("/pronunciation"),
  addPronunciation: (word: string, alias: string, notes?: string) =>
    request("/pronunciation", { method: "POST", body: JSON.stringify({ word, alias, notes }) }),
};

export function subscribeEpisodeEvents(
  id: string,
  onEvent: (e: { stage: string; type: string; message: string; progressPct?: number; data?: Record<string, unknown> }) => void
) {
  const source = new EventSource(`${BASE}/episodes/${id}/events`);
  source.onmessage = (ev) => {
    try {
      onEvent(JSON.parse(ev.data));
    } catch {
      /* ignore malformed event */
    }
  };
  return () => source.close();
}
