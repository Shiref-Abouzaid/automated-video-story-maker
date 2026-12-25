import type Database from "better-sqlite3";
import { newId, nowIso, currentMonthKey } from "../util/ids.js";
import { env } from "../config/env.js";

export type LedgerEntryType =
  | "subscription_cash"
  | "payg_cash"
  | "topup"
  | "tax_reserve"
  | "credit_quota"
  | "stock_quota"
  | "reservation"
  | "unknown_usage";

export interface LedgerSummary {
  monthKey: string;
  budgetUsd: number;
  safetyReserveUsd: number;
  committedCashUsd: number; // subscription + payg + topup + tax, committed
  pendingReservationsUsd: number;
  committedReservationsUsd: number;
  unresolvedUnknownUsageCount: number;
  remainingUsd: number;
  creditQuotas: Record<string, number>;
  stockQuotas: Record<string, number>;
  blocked: boolean;
  blockedReason?: string;
}

export class InsufficientBudgetError extends Error {
  constructor(public readonly remainingUsd: number, public readonly requestedUsd: number) {
    super(
      `Insufficient monthly budget: ${remainingUsd.toFixed(2)} USD remaining, ${requestedUsd.toFixed(2)} USD requested`
    );
    this.name = "InsufficientBudgetError";
  }
}

export class UnresolvedUnknownUsageError extends Error {
  constructor(public readonly count: number) {
    super(`${count} unresolved unknown-cost usage entr${count === 1 ? "y" : "ies"} must be resolved before new paid work`);
    this.name = "UnresolvedUnknownUsageError";
  }
}

function getSafetyReserveUsd(db: Database.Database): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'safety_reserve_usd'").get() as
    | { value: string }
    | undefined;
  return row ? Number(row.value) : 2; // modest default buffer
}

export function getLedgerSummary(db: Database.Database, monthKey: string = currentMonthKey()): LedgerSummary {
  const likePrefix = `${monthKey}%`;

  const committedCash = db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd), 0) as total FROM budget_ledger
       WHERE entry_type IN ('subscription_cash','payg_cash','topup','tax_reserve')
         AND status = 'committed' AND created_at LIKE ?`
    )
    .get(likePrefix) as { total: number };

  const pendingReservations = db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd), 0) as total FROM budget_ledger
       WHERE entry_type = 'reservation' AND status = 'pending' AND created_at LIKE ?`
    )
    .get(likePrefix) as { total: number };

  const committedReservations = db
    .prepare(
      `SELECT COALESCE(SUM(amount_usd), 0) as total FROM budget_ledger
       WHERE entry_type = 'reservation' AND status = 'committed' AND created_at LIKE ?`
    )
    .get(likePrefix) as { total: number };

  const unresolvedUnknown = db
    .prepare(
      `SELECT COUNT(*) as n FROM budget_ledger WHERE entry_type = 'unknown_usage' AND status = 'pending'`
    )
    .get() as { n: number };

  const quotaRows = db
    .prepare(
      `SELECT quota_kind, SUM(quota_units) as total FROM budget_ledger
       WHERE entry_type = 'credit_quota' AND quota_kind IS NOT NULL GROUP BY quota_kind`
    )
    .all() as { quota_kind: string; total: number }[];
  const stockQuotaRows = db
    .prepare(
      `SELECT quota_kind, SUM(quota_units) as total FROM budget_ledger
       WHERE entry_type = 'stock_quota' AND quota_kind IS NOT NULL GROUP BY quota_kind`
    )
    .all() as { quota_kind: string; total: number }[];

  const safetyReserveUsd = getSafetyReserveUsd(db);
  const budgetUsd = env.MONTHLY_BUDGET_USD;
  const remainingUsd =
    budgetUsd - committedCash.total - pendingReservations.total - committedReservations.total - safetyReserveUsd;

  let blocked = false;
  let blockedReason: string | undefined;
  if (unresolvedUnknown.n > 0) {
    blocked = true;
    blockedReason = `${unresolvedUnknown.n} unresolved unknown-cost usage entries`;
  } else if (remainingUsd <= 0) {
    blocked = true;
    blockedReason = "Monthly budget exhausted";
  }

  return {
    monthKey,
    budgetUsd,
    safetyReserveUsd,
    committedCashUsd: committedCash.total,
    pendingReservationsUsd: pendingReservations.total,
    committedReservationsUsd: committedReservations.total,
    unresolvedUnknownUsageCount: unresolvedUnknown.n,
    remainingUsd,
    creditQuotas: Object.fromEntries(quotaRows.map((r) => [r.quota_kind, r.total])),
    stockQuotas: Object.fromEntries(stockQuotaRows.map((r) => [r.quota_kind, r.total])),
    blocked,
    blockedReason,
  };
}

export interface ReserveInput {
  provider: string;
  estimatedUsd: number;
  description: string;
  pricingSource: string;
  pricingUnit: string;
  episodeId?: string;
  relatedRequestId?: string;
}

/**
 * Atomically checks remaining budget and inserts a pending reservation.
 * Synchronous and transactional: with better-sqlite3's single connection and no
 * await between the read and the write, this is race-free under concurrent calls
 * from the same process (the only topology this app runs: one backend process).
 */
export function reserveBudget(db: Database.Database, input: ReserveInput): string {
  const tx = db.transaction((i: ReserveInput) => {
    const summary = getLedgerSummary(db);
    if (summary.unresolvedUnknownUsageCount > 0) {
      throw new UnresolvedUnknownUsageError(summary.unresolvedUnknownUsageCount);
    }
    if (i.estimatedUsd > summary.remainingUsd) {
      throw new InsufficientBudgetError(summary.remainingUsd, i.estimatedUsd);
    }
    const id = newId("ledg");
    db.prepare(
      `INSERT INTO budget_ledger
        (id, entry_type, provider, amount_usd, reservation_id, related_request_id, episode_id, description,
         pricing_source, pricing_unit, pricing_verified_at, status, created_at)
       VALUES (@id, 'reservation', @provider, @amount_usd, @id, @related_request_id, @episode_id, @description,
         @pricing_source, @pricing_unit, @pricing_verified_at, 'pending', @created_at)`
    ).run({
      id,
      provider: i.provider,
      amount_usd: i.estimatedUsd,
      related_request_id: i.relatedRequestId ?? null,
      episode_id: i.episodeId ?? null,
      description: i.description,
      pricing_source: i.pricingSource,
      pricing_unit: i.pricingUnit,
      pricing_verified_at: nowIso(),
      created_at: nowIso(),
    });
    return id;
  });
  return tx(input);
}

/** Marks a reservation committed, optionally correcting the amount to the real reported cost. */
export function commitReservation(db: Database.Database, reservationId: string, actualUsd?: number): void {
  db.prepare(
    `UPDATE budget_ledger SET status = 'committed', amount_usd = COALESCE(@actual, amount_usd)
     WHERE id = @id AND entry_type = 'reservation'`
  ).run({ id: reservationId, actual: actualUsd ?? null });
}

/** Releases a reservation that was never actually charged (cancelled/failed before provider cost). */
export function releaseReservation(db: Database.Database, reservationId: string): void {
  db.prepare(
    `UPDATE budget_ledger SET status = 'released' WHERE id = @id AND entry_type = 'reservation'`
  ).run({ id: reservationId });
}

export function recordUnknownUsage(
  db: Database.Database,
  input: { provider: string; description: string; relatedRequestId?: string; episodeId?: string }
): string {
  const id = newId("ledg");
  db.prepare(
    `INSERT INTO budget_ledger
      (id, entry_type, provider, amount_usd, related_request_id, episode_id, description, status, created_at)
     VALUES (@id, 'unknown_usage', @provider, NULL, @related_request_id, @episode_id, @description, 'pending', @created_at)`
  ).run({
    id,
    provider: input.provider,
    related_request_id: input.relatedRequestId ?? null,
    episode_id: input.episodeId ?? null,
    description: input.description,
    created_at: nowIso(),
  });
  return id;
}

export function resolveUnknownUsage(db: Database.Database, id: string, resolvedUsd: number, note: string): void {
  db.prepare(
    `UPDATE budget_ledger SET status = 'committed', amount_usd = @amt, description = description || ' | resolved: ' || @note
     WHERE id = @id AND entry_type = 'unknown_usage'`
  ).run({ id, amt: resolvedUsd, note });
}

export function recordOwnerEnteredFact(
  db: Database.Database,
  input: {
    entryType: Extract<LedgerEntryType, "subscription_cash" | "topup" | "tax_reserve" | "credit_quota" | "stock_quota">;
    provider: string;
    amountUsd?: number;
    quotaUnits?: number;
    quotaKind?: string;
    description: string;
  }
): string {
  const id = newId("ledg");
  db.prepare(
    `INSERT INTO budget_ledger
      (id, entry_type, provider, amount_usd, quota_units, quota_kind, description, status, created_at)
     VALUES (@id, @entry_type, @provider, @amount_usd, @quota_units, @quota_kind, @description, 'committed', @created_at)`
  ).run({
    id,
    entry_type: input.entryType,
    provider: input.provider,
    amount_usd: input.amountUsd ?? null,
    quota_units: input.quotaUnits ?? null,
    quota_kind: input.quotaKind ?? null,
    description: input.description,
    created_at: nowIso(),
  });
  return id;
}
