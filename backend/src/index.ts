import { resolve } from "node:path";
import { env } from "./config/env.js";
import { openDb } from "./db/client.js";
import { initRunner, recoverOnStartup } from "./workflow/runner.js";
import { buildApp } from "./app.js";

async function main() {
  const dataDir = resolve(env.DATA_DIR);
  const db = openDb(dataDir);
  initRunner(db);
  const app = await buildApp(dataDir, { logger: true });
  await app.listen({ host: env.HOST, port: env.PORT });
  // eslint-disable-next-line no-console
  console.log(`Kan Ya Makan Story Studio backend listening on http://${env.HOST}:${env.PORT} (loopback by default)`);
  const { resumed, held } = recoverOnStartup(db);
  if (resumed.length + held.length > 0) app.log.info({ resumed, held }, "Recovered unfinished episodes");
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
