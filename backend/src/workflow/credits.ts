import type Database from "better-sqlite3";

interface CreditableAsset {
  provider: string;
  creator: string | null;
  source_page_url: string | null;
  license_json: string | null;
}

/** Deduplicated footage credits, ready to paste into the video's description. */
export function buildCreditsSection(db: Database.Database, episodeId: string): string {
  const rows = db
    .prepare(
      `SELECT a.provider, a.creator, a.source_page_url, a.license_json
       FROM assets a JOIN scenes s ON s.asset_id = a.id
       WHERE s.episode_id = ? AND a.provider IN ('pixabay', 'coverr', 'wikimedia')`
    )
    .all(episodeId) as CreditableAsset[];

  const lines = new Set<string>();
  for (const row of rows) {
    const license = row.license_json ? (JSON.parse(row.license_json) as { attribution?: string; type?: string }) : undefined;
    const attribution = license?.attribution ?? row.creator;
    const page = row.source_page_url ? ` (${row.source_page_url})` : "";
    if (attribution) {
      lines.add(`${attribution}${page}`);
    } else if (row.source_page_url) {
      lines.add(`Footage via ${row.provider}: ${row.source_page_url}`);
    }
  }

  if (lines.size === 0) return "";
  const providerCredit = rows.some((r) => r.provider === "coverr") ? "Includes free footage from Coverr (coverr.co).\n" : "";
  return `${providerCredit}${[...lines].join("\n")}`;
}
