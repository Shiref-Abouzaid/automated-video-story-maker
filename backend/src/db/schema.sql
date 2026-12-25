-- Kan Ya Makan Story Studio - SQLite schema
-- better-sqlite3, WAL mode. All money amounts are USD, stored as REAL.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS provider_status (
  provider TEXT PRIMARY KEY,
  state TEXT NOT NULL, -- missing | configured_untested | connected | unauthorized | quota_limited | unsupported | error
  last_checked_at TEXT,
  last_error TEXT,
  details_json TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  event_summary TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  sources_json TEXT NOT NULL, -- array of {url, channel, views, uploadDate, collectedAt}
  score REAL,
  score_breakdown_json TEXT,
  score_is_heuristic INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'proposed', -- proposed | selected | rejected | used
  previously_used_episode_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_candidates_dedup ON candidates(dedup_key);

CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,
  candidate_id TEXT REFERENCES candidates(id),
  seed_query TEXT,
  stage TEXT NOT NULL DEFAULT 'DISCOVERY',
  status TEXT NOT NULL DEFAULT 'active', -- active | paused_budget | paused_review | needs_reauth | failed | cancelled | ready
  target_seconds INTEGER NOT NULL,
  aspect_ratio TEXT, -- '16:9' | '9:16' — required for every new episode at creation time;
                      -- NULL only on rows from before this column existed, which the runner
                      -- blocks on until the owner completes them.
  timeline_url TEXT, -- the real, persisted InVideo project/timeline URL returned by add_media,
                      -- never a fabricated reference. EXPORT reads this instead of inventing one.
  shorts_count INTEGER NOT NULL DEFAULT 0,
  script_json TEXT,
  script_hash TEXT,
  script_revision INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT,
  approved_script_hash TEXT,
  budget_authorized_usd REAL,
  output_scope_json TEXT,
  voice_config_json TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS research_claims (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  claim TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'documented', -- documented | disputed | dramatized_framing
  source_name TEXT,
  source_url TEXT,
  source_date TEXT,
  confidence TEXT, -- high | medium | low
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS pronunciation_dictionary (
  id TEXT PRIMARY KEY,
  word TEXT NOT NULL,
  alias TEXT NOT NULL,
  notes TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS scenes (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  segment_index INTEGER NOT NULL,
  canonical_text TEXT NOT NULL,
  speech_text TEXT NOT NULL,
  start_ms INTEGER,
  end_ms INTEGER,
  visual_intent TEXT,
  search_terms_json TEXT,
  constraints_json TEXT,
  asset_id TEXT,
  crop_motion_json TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | sourced | flagged | approved
  flag_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_scenes_episode ON scenes(episode_id);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL, -- invideo_stock | pexels | original_still | generated
  provider_asset_id TEXT,
  kind TEXT NOT NULL, -- video | image
  local_path TEXT,
  source_page_url TEXT, -- human-viewable attribution/credits page, never a direct file
  remote_media_url TEXT, -- the provider's own direct, publicly fetchable file URL (CDN), usable as InVideo's media_url
  invideo_sequence_url TEXT, -- for provider invideo_stock: the project's own sequence URL wrapping this stock pick, from add_media/read — usable directly as edit_timeline's `asset` field, with no further add_media call
  creator TEXT,
  license_json TEXT,
  inspection_json TEXT, -- vision pass result
  inspected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS provider_requests (
  id TEXT PRIMARY KEY,
  episode_id TEXT REFERENCES episodes(id),
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT,
  request_json TEXT,
  remote_id TEXT,
  status TEXT NOT NULL DEFAULT 'dispatched', -- dispatched | polling | succeeded | failed | needs_confirmation | reconciling | unknown
  estimated_cost_usd REAL,
  actual_cost_usd REAL,
  reservation_id TEXT,
  error_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_provider_requests_episode ON provider_requests(episode_id);
CREATE INDEX IF NOT EXISTS idx_provider_requests_idempotency ON provider_requests(idempotency_key);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  stage TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_checkpoints_episode ON checkpoints(episode_id);

-- Budget ledger: every row is an immutable fact. Current balance is derived by summing.
CREATE TABLE IF NOT EXISTS budget_ledger (
  id TEXT PRIMARY KEY,
  entry_type TEXT NOT NULL, -- subscription_cash | payg_cash | topup | tax_reserve | credit_quota | stock_quota | reservation | actual_usage | unknown_usage | release
  provider TEXT,
  amount_usd REAL, -- null when this entry tracks a non-cash quota (see quota_units)
  quota_units REAL,
  quota_kind TEXT, -- e.g. 'invideo_stock_license'
  reservation_id TEXT,
  related_request_id TEXT,
  episode_id TEXT,
  description TEXT,
  pricing_source TEXT,
  pricing_unit TEXT,
  pricing_verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'committed', -- pending | committed | released
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ledger_reservation ON budget_ledger(reservation_id);
CREATE INDEX IF NOT EXISTS idx_ledger_month ON budget_ledger(created_at);

CREATE TABLE IF NOT EXISTS job_events (
  id TEXT PRIMARY KEY,
  episode_id TEXT NOT NULL REFERENCES episodes(id),
  stage TEXT NOT NULL,
  type TEXT NOT NULL, -- progress | log | error | needs_confirmation | needs_review
  message TEXT NOT NULL,
  progress_pct REAL,
  data_json TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_job_events_episode ON job_events(episode_id);

-- 24h response cache for stock-video search providers (Pixabay, Coverr) — avoids repeat calls
-- for the same query and helps stay under a provider's rate limit (e.g. Coverr's free-tier
-- 50 requests/hour). Never used for provider credentials or any paid/generated media.
CREATE TABLE IF NOT EXISTS stock_search_cache (
  cache_key TEXT PRIMARY KEY, -- `${provider}:${normalized query}`
  provider TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
