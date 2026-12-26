import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import sensible from "@fastify/sensible";
import fastifyStatic from "@fastify/static";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { ZodError } from "zod";
import { env } from "./config/env.js";
import episodeRoutes from "./routes/episodes.js";
import connectionRoutes from "./routes/connections.js";
import budgetRoutes from "./routes/budget.js";
import miscRoutes from "./routes/misc.js";
import publishRoutes from "./routes/publish.js";

/** Assumes openDb() has already been called (routes read the db via the getDb() singleton). */
export async function buildApp(dataDir: string, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  mkdirSync(join(dataDir, "exports"), { recursive: true });
  mkdirSync(join(dataDir, "episodes"), { recursive: true });

  const app = Fastify({ logger: opts.logger ?? false });

  // A malformed/missing-field request body is a client error, not a server error —
  // without this, every route's `Schema.parse(req.body)` throw surfaces as a 500.
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", message: err.issues[0]?.message, issues: err.issues });
    }
    reply.send(err);
  });

  await app.register(cors, { origin: [`http://${env.HOST}:5173`, "http://localhost:5173"] });
  await app.register(sensible);
  await app.register(fastifyStatic, { root: join(dataDir, "exports"), prefix: "/exports/", decorateReply: false });
  await app.register(fastifyStatic, { root: join(dataDir, "episodes"), prefix: "/files/", decorateReply: false });

  await app.register(episodeRoutes);
  await app.register(connectionRoutes);
  await app.register(budgetRoutes);
  await app.register(miscRoutes);
  await app.register(publishRoutes);

  return app;
}
