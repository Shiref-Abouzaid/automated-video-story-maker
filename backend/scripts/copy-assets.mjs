import { mkdirSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(root, "src", "db", "schema.sql");
const dest = join(root, "dist", "db", "schema.sql");
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(src, dest);
