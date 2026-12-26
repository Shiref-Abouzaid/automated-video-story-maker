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
    let message: string | undefined;
    try {
      message = (JSON.parse(body) as { message?: string }).message;
    } catch {
      /* not JSON */
    }
    throw new Error(message ?? `${res.status} ${res.statusText}: ${body}`);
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
  error_json: string | null;
  video_outdated?: boolean;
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
  pixabay: ProviderStatus;
  coverr: ProviderStatus;
}

export interface Scene {
  id: string;
  segment_index: number;
  canonical_text: string;
  speech_text: string;
  visual_intent: string | null;
  search_terms_json: string | null;
  start_ms: number | null;
  end_ms: number | null;
  status: string;
  flag_reason: string | null;
  provider: string | null;
  kind: "video" | "image" | null;
  creator: string | null;
  source_page_url: string | null;
  clipUrl: string | null;
}

export interface PronunciationNote {
  id: string;
  word: string;
  alias: string;
  notes: string | null;
}

export interface PublishKit {
  titles: string[];
  description: string;
  tags: string[];
  thumbnails: { headline: string; position: "top" | "bottom"; url: string }[];
}

export interface VoiceTake {
  modelId: string;
  voiceId: string;
  voiceSettings: Record<string, unknown> | null;
  durationSeconds: number;
  createdAt: string;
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
  approveEpisode: (id: string) => request<Episode>(`/episodes/${id}/approve`, { method: "POST" }),
  deleteEpisode: (id: string) => request<void>(`/episodes/${id}`, { method: "DELETE" }),
  cancelEpisode: (id: string) => request<Episode>(`/episodes/${id}/cancel`, { method: "POST" }),
  resumeEpisode: (id: string) => request<Episode>(`/episodes/${id}/resume`, { method: "POST" }),
  replaceScene: (id: string, sceneId: string, query?: string) =>
    request<{ ok: true }>(`/episodes/${id}/scenes/${sceneId}/replace`, { method: "POST", body: JSON.stringify({ query: query || undefined }) }),
  renderVideo: (id: string) => request<Episode>(`/episodes/${id}/render`, { method: "POST" }),
  saveScript: (id: string, lines: string[]) =>
    request<Episode>(`/episodes/${id}/script`, { method: "PATCH", body: JSON.stringify({ segments: lines.map((canonicalText) => ({ canonicalText })) }) }),
  publishKit: (id: string) => request<{ kit: PublishKit | null }>(`/episodes/${id}/publish-kit`),
  makePublishKit: (id: string) => request<{ kit: PublishKit }>(`/episodes/${id}/publish-kit`, { method: "POST" }),
  redrawThumbnail: (id: string, index: number, change: { headline?: string; position?: "top" | "bottom"; nextPicture?: boolean }) =>
    request<{ kit: PublishKit }>(`/episodes/${id}/publish-kit/thumbnails/${index}`, { method: "POST", body: JSON.stringify(change) }),
  regenerateVoice: (id: string) => request<Episode>(`/episodes/${id}/regenerate-voice`, { method: "POST" }),
  voiceTake: (id: string) => request<{ take: VoiceTake | null; currentModel: string }>(`/episodes/${id}/voice`),
  scenes: (id: string) => request<Scene[]>(`/episodes/${id}/scenes`),
  claims: (id: string) => request<unknown[]>(`/episodes/${id}/claims`),
  providerRequests: (id: string) => request<unknown[]>(`/episodes/${id}/provider-requests`),
  connections: () => request<ConnectionsResponse>("/connections"),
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
  pronunciation: () => request<PronunciationNote[]>("/pronunciation"),
  removePronunciation: (id: string) => request<void>(`/pronunciation/${id}`, { method: "DELETE" }),
  tryPronunciation: (text: string, speak: boolean) =>
    request<{ spoken: string; unresolved: boolean; audio: string | null }>("/pronunciation/try", { method: "POST", body: JSON.stringify({ text, speak }) }),
  addPronunciation: (word: string, notes: string, alias: string) =>
    request("/pronunciation", { method: "POST", body: JSON.stringify({ word, alias, notes }) }),
};

export function subscribeEpisodeEvents(
  id: string,
  onEvent: (e: { stage: string; type: string; message: string; progressPct?: number; data?: Record<string, unknown> }) => void,
  onOpen: () => void
) {
  const source = new EventSource(`${BASE}/episodes/${id}/events`);
  source.onopen = onOpen; // the server replays the whole log on every (re)connect
  source.onmessage = (ev) => {
    try {
      onEvent(JSON.parse(ev.data));
    } catch {
      /* ignore malformed event */
    }
  };
  return () => source.close();
}
