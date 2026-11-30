/**
 * #1724 follow-up — a correction credit (a removed player, a cheaper cost) is
 * not a payment. The "games paid" streak must not read one as paid.
 */
import { describe, it, expect } from "vitest";
import { computeStreak, OUTSTANDING_CLEARING_REASONS, type WalletTx } from "~/lib/wallet";

function tx(over: Partial<WalletTx>): WalletTx {
  return {
    reason: "per_game_share",
    direction: "debit",
    amountCents: 500,
    eventInstanceId: "game-1",
    createdAt: new Date("2026-11-01T12:00:00Z"),
    ...over,
  } as WalletTx;
}

const latest = (over: Partial<WalletTx> = {}) => tx({ eventInstanceId: "game-2", createdAt: new Date("2026-11-08T12:00:00Z"), ...over });

describe("computeStreak ignores correction credits", () => {
  it("counts a game whose share was paid", () => {
    const streak = computeStreak(
      [latest(), latest({ reason: "payment_received", direction: "credit", amountCents: 500 })],
      OUTSTANDING_CLEARING_REASONS,
      new Set(),
    );
    expect(streak).toBe(1);
  });

  it("counts a game whose cost was lowered and then paid in full", () => {
    // Charge 5, lower the cost to 3 (a 2 correction credit), pay 3.
    const streak = computeStreak(
      [
        latest(),
        latest({ reason: "cost_adjustment", direction: "credit", amountCents: 200 }),
        latest({ reason: "payment_received", direction: "credit", amountCents: 300 }),
      ],
      OUTSTANDING_CLEARING_REASONS,
      new Set(),
    );
    expect(streak).toBe(1);
  });

  it("counts a removed-then-re-added game once the net share is paid", () => {
    // Debit 5, removal credit 5, re-add debit 5, then a 5 payment: net 5.
    const streak = computeStreak(
      [
        latest(),
        latest({ reason: "cost_adjustment", direction: "credit", amountCents: 500 }),
        latest(),
        latest({ reason: "payment_received", direction: "credit", amountCents: 500 }),
      ],
      OUTSTANDING_CLEARING_REASONS,
      new Set(),
    );
    expect(streak).toBe(1);
  });

  it("does not count a game where the share was only corrected away", () => {
    // Debit 500 + a 500 correction from removing the player: nothing was paid.
    const streak = computeStreak(
      [
        latest(),
        latest({ reason: "cost_adjustment", direction: "credit", amountCents: 500 }),
        tx({ eventInstanceId: "game-1" }),
        tx({ eventInstanceId: "game-1", reason: "payment_received", direction: "credit", amountCents: 500 }),
      ],
      OUTSTANDING_CLEARING_REASONS,
      new Set(),
    );
    // A fully corrected game is "no charge", so it neither counts nor breaks
    // the streak; the older, genuinely paid game still counts.
    expect(streak).toBe(1);
  });
});
