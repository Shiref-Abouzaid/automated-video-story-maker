import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getDb } from "../db/client.js";
import { getLedgerSummary, recordOwnerEnteredFact, resolveUnknownUsage } from "../budget/ledger.js";

const FactBody = z.object({
  entryType: z.enum(["subscription_cash", "topup", "tax_reserve", "credit_quota", "stock_quota"]),
  provider: z.string(),
  amountUsd: z.number().optional(),
  quotaUnits: z.number().optional(),
  quotaKind: z.string().optional(),
  description: z.string(),
});

const ResolveUnknownBody = z.object({
  resolvedUsd: z.number().nonnegative(),
  note: z.string(),
});

export default async function budgetRoutes(app: FastifyInstance) {
  const db = getDb();

  app.get("/api/budget", async () => getLedgerSummary(db));

  app.get("/api/budget/ledger", async (req) => {
    const q = req.query as { monthKey?: string };
    const where = q.monthKey ? "WHERE created_at LIKE @prefix" : "";
    const rows = db
      .prepare(`SELECT * FROM budget_ledger ${where} ORDER BY created_at DESC LIMIT 500`)
      .all(q.monthKey ? { prefix: `${q.monthKey}%` } : {});
    return rows;
  });

  app.post("/api/budget/facts", async (req, reply) => {
    const body = FactBody.parse(req.body);
    const id = recordOwnerEnteredFact(db, body);
    return reply.code(201).send({ id });
  });

  app.post<{ Params: { id: string } }>("/api/budget/unknown/:id/resolve", async (req) => {
    const body = ResolveUnknownBody.parse(req.body);
    resolveUnknownUsage(db, req.params.id, body.resolvedUsd, body.note);
    return { ok: true };
  });
}
