import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "../src/db/client.js";
import type Database from "better-sqlite3";

export function withTempDb<T>(fn: (db: Database.Database, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "kym-test-"));
  const db = createDb(join(dir, "test.db"));
  try {
    return fn(db, dir);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
