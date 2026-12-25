import type Database from "better-sqlite3";

const TTL_MS = 24 * 60 * 60 * 1000;

function cacheKey(provider: string, query: string, extra: string): string {
  return `${provider}:${query.trim().toLowerCase()}:${extra}`;
}

/** Returns a cached raw response body (parsed) if it's younger than 24h, else undefined. */
export function getCachedSearch<T>(db: Database.Database, provider: string, query: string, extra = ""): T | undefined {
  const row = db.prepare("SELECT response_json, created_at FROM stock_search_cache WHERE cache_key = ?").get(cacheKey(provider, query, extra)) as
    | { response_json: string; created_at: string }
    | undefined;
  if (!row) return undefined;
  const age = Date.now() - new Date(row.created_at).getTime();
  if (age > TTL_MS) return undefined;
  try {
    return JSON.parse(row.response_json) as T;
  } catch {
    return undefined;
  }
}

export function setCachedSearch(db: Database.Database, provider: string, query: string, response: unknown, extra = ""): void {
  const key = cacheKey(provider, query, extra);
  db.prepare(
    `INSERT INTO stock_search_cache (cache_key, provider, response_json, created_at)
     VALUES (@cache_key, @provider, @response_json, @created_at)
     ON CONFLICT(cache_key) DO UPDATE SET response_json = excluded.response_json, created_at = excluded.created_at`
  ).run({ cache_key: key, provider, response_json: JSON.stringify(response), created_at: new Date().toISOString() });
}
