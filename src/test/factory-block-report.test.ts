import { describe, expect, it } from "vitest";
import { blockKind, blockNotice, ownerQuestion, reportedBlockKind } from "../../scripts/factory/block-report.ts";

const question = JSON.stringify({ question: "Keep the opt-in default off?", recommendation: "Yes, preserve existing behavior." });

describe("blocked work does not imply a missing owner decision", () => {
  it.each(["failure", "cancelled", "skipped", "", undefined])("classifies agent outcome %s as technical even with a partial blocked handoff", outcome => {
    expect(blockKind("blocked", outcome, question)).toBe("technical");
  });
  it("requires a successful, explicit decision handoff", () => {
    expect(blockKind("blocked\n", "success\n", question)).toBe("decision");
    expect(blockKind("blocked", "success")).toBe("unknown");
    expect(blockKind("review", "success")).toBe("technical");
    expect(blockKind(undefined, "success")).toBe("technical");
  });
  it("routes technical failures to diagnosis without resetting budgets or asking for a product decision", () => {
    const body = blockNotice("technical", "Cabeda");
    expect(body).toContain("<!-- factory:block:technical -->");
    expect(body).toContain("Technical recovery");
    expect(body).not.toContain("needs your decision");
    expect(body).not.toContain("/factory resume");
    expect(body).toContain("budget");
  });
  it("does not invent a decision for a legacy hold", () => {
    expect(blockNotice("unknown", "Cabeda")).toContain("not been classified");
    expect(blockNotice("unknown", "Cabeda")).not.toContain("needs your decision");
  });
  it("asks for a concrete choice for an explicit decision handoff", () => {
    const body = blockNotice("decision", "Cabeda", question);
    expect(body).toContain("concrete choice");
    expect(body).toContain("/factory resume");
    expect(body).toContain("Keep the opt-in default off?");
    expect(body).toContain("Yes, preserve existing behavior.");
  });
  it.each([undefined, "", "bad JSON", "null", "{}", '{"question":"?","recommendation":" "}', JSON.stringify({ question: "?", recommendation: "x".repeat(2001) })])("does not claim a concrete decision for invalid handoff %s", raw => {
    expect(ownerQuestion(raw)).toBeNull();
    expect(blockKind("blocked", "success", raw)).toBe("unknown");
  });
  it("uses only recent registered publishers, not old reports, quoted markers or strangers", () => {
    const since = "2026-12-06T10:00:00Z";
    const report = { author: "factory[bot]", body: "<!-- factory:block:technical -->\nfailed", createdAt: "2026-12-06T09:59:59Z" };
    expect(reportedBlockKind([report], since, [report.author])).toBe("technical");
    for (const bad of [
      { ...report, author: "stranger" },
      { ...report, createdAt: "2026-12-05T10:00:00Z" },
      { ...report, body: `quoted ${report.body}` },
      { ...report, createdAt: "invalid" },
    ]) expect(reportedBlockKind([bad], since, [report.author])).toBe("unknown");
    expect(reportedBlockKind([report], "", [report.author])).toBe("unknown");
  });
});
