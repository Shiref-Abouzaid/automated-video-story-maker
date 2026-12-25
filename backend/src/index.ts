import { resolve } from "node:path";
import { env } from "./config/env.js";
import { openDb } from "./db/client.js";
import { initRunner, reconcileOnStartup } from "./workflow/runner.js";
import { buildApp } from "./app.js";

async function main() {
  const dataDir = resolve(env.DATA_DIR);
  const db = openDb(dataDir);
  initRunner(db);
  const reconciled = reconcileOnStartup(db);
  if (reconciled > 0) {
    // eslint-disable-next-line no-console
    console.warn(`Reconciled ${reconciled} in-flight provider request(s) left over from a previous run.`);
  }

  const app = await buildApp(dataDir, { logger: true });
  await app.listen({ host: env.HOST, port: env.PORT });
  // eslint-disable-next-line no-console
  console.log(`Kan Ya Makan Story Studio backend listening on http://${env.HOST}:${env.PORT} (loopback by default)`);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
