import type Database from "better-sqlite3";
import { newId, nowIso } from "../util/ids.js";
import type { Stage, EpisodeStatus } from "../workflow/stages.js";
import type { AspectRatio } from "../workflow/videoFormat.js";

export interface EpisodeRow {
  id: string;
  candidate_id: string | null;
  seed_query: string | null;
  stage: Stage;
  status: EpisodeStatus;
  target_seconds: number;
  aspect_ratio: AspectRatio | null; // null only for legacy episodes predating this field
  shorts_count: number;
  script_json: string | null;
  script_hash: string | null;
  script_revision: number;
  approved_at: string | null;
  approved_script_hash: string | null;
  budget_authorized_usd: number | null;
  output_scope_json: string | null;
  voice_config_json: string | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
}

export function createEpisode(
  db: Database.Database,
  input: { candidateId?: string; seedQuery?: string; targetSeconds: number; aspectRatio: AspectRatio; shortsCount: number }
): EpisodeRow {
  const id = newId("ep");
  const now = nowIso();
  db.prepare(
    `INSERT INTO episodes (id, candidate_id, seed_query, stage, status, target_seconds, aspect_ratio, shorts_count, created_at, updated_at)
     VALUES (@id, @candidate_id, @seed_query, 'RESEARCH', 'active', @target_seconds, @aspect_ratio, @shorts_count, @now, @now)`
  ).run({
    id,
    candidate_id: input.candidateId ?? null,
    seed_query: input.seedQuery ?? null,
    target_seconds: input.targetSeconds,
    aspect_ratio: input.aspectRatio,
    shorts_count: input.shortsCount,
    now,
  });
  return getEpisode(db, id)!;
}

export function getEpisode(db: Database.Database, id: string): EpisodeRow | undefined {
  return db.prepare("SELECT * FROM episodes WHERE id = ?").get(id) as EpisodeRow | undefined;
}

export function listEpisodes(db: Database.Database): EpisodeRow[] {
  return db.prepare("SELECT * FROM episodes ORDER BY created_at DESC").all() as EpisodeRow[];
}

export function updateEpisode(db: Database.Database, id: string, fields: Partial<Record<string, unknown>>): void {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE episodes SET ${setClause}, updated_at = @updated_at WHERE id = @id`).run({
    ...fields,
    id,
    updated_at: nowIso(),
  });
}

export function saveCheckpoint(db: Database.Database, episodeId: string, stage: Stage, payload: unknown): string {
  const id = newId("ckpt");
  db.prepare(`INSERT INTO checkpoints (id, episode_id, stage, payload_json, created_at) VALUES (?, ?, ?, ?, ?)`).run(
    id,
    episodeId,
    stage,
    JSON.stringify(payload),
    nowIso()
  );
  return id;
}

export function latestCheckpoint(db: Database.Database, episodeId: string, stage: Stage): unknown | undefined {
  const row = db
    .prepare(`SELECT payload_json FROM checkpoints WHERE episode_id = ? AND stage = ? ORDER BY created_at DESC LIMIT 1`)
    .get(episodeId, stage) as { payload_json: string } | undefined;
  return row ? JSON.parse(row.payload_json) : undefined;
}

export interface ProviderRequestRow {
  id: string;
  episode_id: string | null;
  provider: string;
  operation: string;
  idempotency_key: string | null;
  request_json: string | null;
  remote_id: string | null;
  status: string;
  estimated_cost_usd: number | null;
  actual_cost_usd: number | null;
  reservation_id: string | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
}

export function createProviderRequest(
  db: Database.Database,
  input: {
    episodeId?: string;
    provider: string;
    operation: string;
    idempotencyKey?: string;
    requestPayload?: unknown;
    estimatedCostUsd?: number;
    reservationId?: string;
  }
): ProviderRequestRow {
  const id = newId("preq");
  const now = nowIso();
  db.prepare(
    `INSERT INTO provider_requests
      (id, episode_id, provider, operation, idempotency_key, request_json, status, estimated_cost_usd, reservation_id, created_at, updated_at)
     VALUES (@id, @episode_id, @provider, @operation, @idempotency_key, @request_json, 'dispatched', @estimated_cost_usd, @reservation_id, @now, @now)`
  ).run({
    id,
    episode_id: input.episodeId ?? null,
    provider: input.provider,
    operation: input.operation,
    idempotency_key: input.idempotencyKey ?? null,
    request_json: input.requestPayload ? JSON.stringify(input.requestPayload) : null,
    estimated_cost_usd: input.estimatedCostUsd ?? null,
    reservation_id: input.reservationId ?? null,
    now,
  });
  return db.prepare("SELECT * FROM provider_requests WHERE id = ?").get(id) as ProviderRequestRow;
}

export function updateProviderRequest(db: Database.Database, id: string, fields: Partial<Record<string, unknown>>): void {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE provider_requests SET ${setClause}, updated_at = @updated_at WHERE id = @id`).run({
    ...fields,
    id,
    updated_at: nowIso(),
  });
}

export function findPendingProviderRequests(db: Database.Database): ProviderRequestRow[] {
  return db.prepare(`SELECT * FROM provider_requests WHERE status IN ('dispatched','polling')`).all() as ProviderRequestRow[];
}

export function insertScene(
  db: Database.Database,
  input: {
    episodeId: string;
    segmentIndex: number;
    canonicalText: string;
    speechText: string;
    visualIntent?: string;
    searchTerms?: string[];
    archiveQuery?: string;
  }
): string {
  const id = newId("scene");
  db.prepare(
    `INSERT INTO scenes (id, episode_id, segment_index, canonical_text, speech_text, visual_intent, search_terms_json, archive_query, created_at, updated_at)
     VALUES (@id, @episode_id, @segment_index, @canonical_text, @speech_text, @visual_intent, @search_terms_json, @archive_query, @now, @now)`
  ).run({
    id,
    episode_id: input.episodeId,
    segment_index: input.segmentIndex,
    canonical_text: input.canonicalText,
    speech_text: input.speechText,
    visual_intent: input.visualIntent ?? null,
    search_terms_json: input.searchTerms ? JSON.stringify(input.searchTerms) : null,
    archive_query: input.archiveQuery ?? null,
    now: nowIso(),
  });
  return id;
}

export function listScenes(db: Database.Database, episodeId: string) {
  return db.prepare(`SELECT * FROM scenes WHERE episode_id = ? ORDER BY segment_index ASC`).all(episodeId) as {
    id: string;
    episode_id: string;
    segment_index: number;
    canonical_text: string;
    speech_text: string;
    start_ms: number | null;
    end_ms: number | null;
    visual_intent: string | null;
    search_terms_json: string | null;
    archive_query: string | null;
    asset_id: string | null;
    constraints_json: string | null;
    status: string;
    flag_reason: string | null;
  }[];
}

export function deleteScenesForEpisode(db: Database.Database, episodeId: string): void {
  db.prepare("DELETE FROM scenes WHERE episode_id = ?").run(episodeId);
}

/** Removes an episode and what belongs only to it. Spending stays in budget_ledger, so the month still adds up. */
export function deleteEpisode(db: Database.Database, id: string): void {
  db.transaction(() => {
    const assets = db.prepare("SELECT DISTINCT asset_id FROM scenes WHERE episode_id = ? AND asset_id IS NOT NULL").all(id) as { asset_id: string }[];
    for (const table of ["scenes", "research_claims", "checkpoints", "job_events", "provider_requests"]) db.prepare(`DELETE FROM ${table} WHERE episode_id = ?`).run(id);
    for (const { asset_id } of assets) db.prepare("DELETE FROM assets WHERE id = @id AND NOT EXISTS (SELECT 1 FROM scenes WHERE asset_id = @id)").run({ id: asset_id });
    db.prepare("DELETE FROM episodes WHERE id = ?").run(id);
  })();
}

export function getScene(db: Database.Database, id: string) {
  return db.prepare(`SELECT * FROM scenes WHERE id = ?`).get(id) as ReturnType<typeof listScenes>[number] | undefined;
}

export function updateScene(db: Database.Database, id: string, fields: Partial<Record<string, unknown>>): void {
  const keys = Object.keys(fields);
  if (keys.length === 0) return;
  const setClause = keys.map((k) => `${k} = @${k}`).join(", ");
  db.prepare(`UPDATE scenes SET ${setClause}, updated_at = @updated_at WHERE id = @id`).run({ ...fields, id, updated_at: nowIso() });
}

export function insertAsset(
  db: Database.Database,
  input: {
    provider: string;
    providerAssetId?: string;
    kind: "video" | "image";
    localPath?: string;
    sourcePageUrl?: string;
    remoteMediaUrl?: string;
    creator?: string;
    license?: unknown;
  }
): string {
  const id = newId("asset");
  db.prepare(
    `INSERT INTO assets (id, provider, provider_asset_id, kind, local_path, source_page_url, remote_media_url, creator, license_json, created_at)
     VALUES (@id, @provider, @provider_asset_id, @kind, @local_path, @source_page_url, @remote_media_url, @creator, @license_json, @now)`
  ).run({
    id,
    provider: input.provider,
    provider_asset_id: input.providerAssetId ?? null,
    kind: input.kind,
    local_path: input.localPath ?? null,
    source_page_url: input.sourcePageUrl ?? null,
    remote_media_url: input.remoteMediaUrl ?? null,
    creator: input.creator ?? null,
    license_json: input.license ? JSON.stringify(input.license) : null,
    now: nowIso(),
  });
  return id;
}

export interface AssetRow {
  id: string;
  provider: string;
  provider_asset_id: string | null;
  kind: "video" | "image";
  local_path: string | null;
  source_page_url: string | null;
  remote_media_url: string | null;
}

export function getAsset(db: Database.Database, id: string): AssetRow | undefined {
  return db.prepare("SELECT * FROM assets WHERE id = ?").get(id) as AssetRow | undefined;
}
