import { describe, expect, it } from "vitest";
import { canPromote } from "../../scripts/factory/promotion.ts";
const finding = { confidence: "high", cost: "S", files: ["src/components/Event.tsx"],
  repro: ["Open an event"], autonomy: { door: "two-way", rollback: "Revert the PR", effects: "none", decisions: [] } };
describe("autonomous issue promotion", () => {
  it("admits a reproducible reversible issue with no outstanding decision", () => {
    expect(canPromote(finding)).toBe(true);
  });
  it.each([
    { files: ["factory.json"] }, { files: ["./factory.json"] }, { files: ["./prisma/schema.prisma"] }, { files: ["prisma/schema.prisma"] },
    { autonomy: { ...finding.autonomy, effects: "sends messages" } },
    { autonomy: { ...finding.autonomy, decisions: ["Choose a payment provider"] } },
    { confidence: "medium" }, { repro: [] }, { files: ["../outside"] },
  ])("leaves ineligible work for an owner decision", (change) => {
    expect(canPromote({ ...finding, ...change })).toBe(false);
  });
});
