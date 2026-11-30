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
    // The most recent game is not paid, so the streak stops there.
    expect(streak).toBe(0);
  });
});
