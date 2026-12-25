import { describe, it, expect } from "vitest";
import { withTempDb } from "./helpers.js";
import {
  reserveBudget,
  commitReservation,
  releaseReservation,
  getLedgerSummary,
  recordUnknownUsage,
  resolveUnknownUsage,
  InsufficientBudgetError,
  UnresolvedUnknownUsageError,
  recordOwnerEnteredFact,
} from "../src/budget/ledger.js";

describe("budget ledger", () => {
  it("reserves against remaining budget and commits", () => {
    withTempDb((db) => {
      const before = getLedgerSummary(db);
      expect(before.remainingUsd).toBeCloseTo(before.budgetUsd - before.safetyReserveUsd, 5);

      const id = reserveBudget(db, {
        provider: "gemini",
        estimatedUsd: 1,
        description: "test call",
        pricingSource: "test",
        pricingUnit: "test",
      });
      const afterReserve = getLedgerSummary(db);
      expect(afterReserve.pendingReservationsUsd).toBeCloseTo(1, 5);

      commitReservation(db, id, 0.8);
      const afterCommit = getLedgerSummary(db);
      expect(afterCommit.pendingReservationsUsd).toBe(0);
      expect(afterCommit.committedReservationsUsd).toBeCloseTo(0.8, 5);
    });
  });

  it("releases a reservation without charging it", () => {
    withTempDb((db) => {
      const id = reserveBudget(db, { provider: "gemini", estimatedUsd: 2, description: "x", pricingSource: "t", pricingUnit: "t" });
      releaseReservation(db, id);
      const summary = getLedgerSummary(db);
      expect(summary.pendingReservationsUsd).toBe(0);
      expect(summary.committedReservationsUsd).toBe(0);
    });
  });

  it("refuses a reservation that exceeds the remaining budget", () => {
    withTempDb((db) => {
      const summary = getLedgerSummary(db);
      expect(() =>
        reserveBudget(db, {
          provider: "gemini",
          estimatedUsd: summary.remainingUsd + 10,
          description: "too big",
          pricingSource: "t",
          pricingUnit: "t",
        })
      ).toThrow(InsufficientBudgetError);
    });
  });

  it("blocks new reservations while unknown-cost usage is unresolved", () => {
    withTempDb((db) => {
      recordUnknownUsage(db, { provider: "invideo", description: "unclear export price" });
      expect(() =>
        reserveBudget(db, { provider: "gemini", estimatedUsd: 0.01, description: "x", pricingSource: "t", pricingUnit: "t" })
      ).toThrow(UnresolvedUnknownUsageError);
    });
  });

  it("unblocks once unknown usage is resolved with a real amount", () => {
    withTempDb((db) => {
      const id = recordUnknownUsage(db, { provider: "invideo", description: "unclear" });
      resolveUnknownUsage(db, id, 0.5, "confirmed via dashboard");
      const id2 = reserveBudget(db, { provider: "gemini", estimatedUsd: 0.01, description: "x", pricingSource: "t", pricingUnit: "t" });
      expect(id2).toBeTruthy();
    });
  });

  it("does not double-count a subscription and its included credits as two cash bills", () => {
    withTempDb((db) => {
      recordOwnerEnteredFact(db, { entryType: "subscription_cash", provider: "invideo", amountUsd: 20, description: "InVideo plan" });
      recordOwnerEnteredFact(db, { entryType: "credit_quota", provider: "invideo", quotaUnits: 100, quotaKind: "invideo_stock_license", description: "included stock licenses" });
      const summary = getLedgerSummary(db);
      expect(summary.committedCashUsd).toBeCloseTo(20, 5);
      expect(summary.creditQuotas.invideo_stock_license).toBe(100);
    });
  });

  it("many sequential $1 reservations never let committed spend exceed the budget (race-free: synchronous, single connection)", () => {
    withTempDb((db) => {
      const start = getLedgerSummary(db);
      const expectedSuccesses = Math.floor(start.remainingUsd + 1e-9);
      const attempts = expectedSuccesses + 10;
      const ids: string[] = [];
      let failures = 0;
      for (let i = 0; i < attempts; i++) {
        try {
          ids.push(reserveBudget(db, { provider: "gemini", estimatedUsd: 1, description: `chunk ${i}`, pricingSource: "t", pricingUnit: "t" }));
        } catch (err) {
          if (err instanceof InsufficientBudgetError) failures++;
          else throw err;
        }
      }
      expect(ids).toHaveLength(expectedSuccesses);
      expect(failures).toBe(attempts - expectedSuccesses);
      const after = getLedgerSummary(db);
      expect(after.remainingUsd).toBeGreaterThanOrEqual(-1e-6);
    });
  });
});
