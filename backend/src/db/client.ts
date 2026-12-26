import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

let db: Database.Database | undefined;

/** Opens a standalone database (used by tests to get full isolation, no shared singleton). */
export function createDb(file: string): Database.Database {
  const instance = new Database(file);
  instance.pragma("journal_mode = WAL");
  instance.pragma("foreign_keys = ON");
  const schema = readFileSync(join(__dirname, "schema.sql"), "utf8");
  instance.exec(schema);
  migrate(instance);
  return instance;
}

/** CREATE TABLE IF NOT EXISTS never adds columns to an already-existing table, so a column
 * added to schema.sql after a database was first created needs an explicit, idempotent
 * ALTER TABLE here to reach existing databases. */
function migrate(instance: Database.Database): void {
  const episodeColumns = instance.prepare("PRAGMA table_info(episodes)").all() as { name: string }[];
  if (!episodeColumns.some((c) => c.name === "aspect_ratio")) {
    instance.exec("ALTER TABLE episodes ADD COLUMN aspect_ratio TEXT");
  }
  const sceneColumns = instance.prepare("PRAGMA table_info(scenes)").all() as { name: string }[];
  if (!sceneColumns.some((c) => c.name === "archive_query")) {
    instance.exec("ALTER TABLE scenes ADD COLUMN archive_query TEXT");
  }
  const assetColumns = instance.prepare("PRAGMA table_info(assets)").all() as { name: string }[];
  if (!assetColumns.some((c) => c.name === "remote_media_url")) {
    instance.exec("ALTER TABLE assets ADD COLUMN remote_media_url TEXT");
  }
  // Stages that existed only for InVideo or did nothing. Episodes parked there continue from the
  // stage that does the real work; status is untouched, so nothing starts by itself.
  instance.exec(`
    UPDATE episodes SET stage = 'RESEARCH' WHERE stage = 'DISCOVERY';
    UPDATE episodes SET stage = 'VOICE' WHERE stage = 'PRONUNCIATION';
    UPDATE episodes SET stage = 'ASSETS' WHERE stage IN ('SHOT_PLAN', 'QC', 'EXPORT');
  `);
}

export function openDb(dataDir: string): Database.Database {
  if (db) return db;
  mkdirSync(dataDir, { recursive: true });
  db = createDb(join(dataDir, "story-studio.db"));
  return db;
}

export function getDb(): Database.Database {
  if (!db) throw new Error("Database not initialized: call openDb() first");
  return db;
}

/** Test-only: closes and clears the singleton so a later openDb() in the same process starts fresh. */
export function closeDb(): void {
  db?.close();
  db = undefined;
}
