import { describe, expect, it } from "vitest";
import { blockedByMarker, blockKind, blockNotice, failureFingerprint, latestBlockedBy, latestBlockReport, ownerQuestion, reportedBlockKind, technicalBlockNotice } from "../../scripts/factory/block-report.ts";

const question = JSON.stringify({ question: "Keep the opt-in default off?", recommendation: "Yes, preserve existing behavior." });

describe("blocked work does not imply a missing owner decision", () => {
  it.each(["failure", "cancelled", "skipped", "", undefined])("classifies agent outcome %s as technical even with a partial blocked handoff", outcome => {
    expect(blockKind("blocked", outcome, question)).toBe("technical");
  });
  it("requires a successful, explicit decision handoff", () => {
    expect(blockKind("blocked\n", "success\n", question)).toBe("decision");
    expect(blockKind("review", "success")).toBe("technical");
    expect(blockKind(undefined, "success")).toBe("technical");
  });
  it("classifies a successful blocked handoff with no owner question as technical, not unclassified", () => {
    // A Gate 1 rejection or a stranded branch writes status=blocked from a
    // successful agent step. It is exactly the case that used to be posted as
    // `factory:block:unknown` and left on the owner forever (#2469).
    expect(blockKind("blocked", "success")).toBe("technical");
    expect(blockKind("blocked\n", "success\n")).toBe("technical");
    expect(blockKind("blocked", "success", "{}")).toBe("technical");
    expect(blockKind("blocked", "success", '{"question":"?"}')).toBe("technical");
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
    expect(blockKind("blocked", "success", raw)).toBe("technical");
  });
  it("renders the new technical hold as retriable and keeps unknown only for legacy notices", () => {
    const kind = blockKind("blocked", "success");
    const notice = technicalBlockNotice("Cabeda", "**Blocked.** Gate 1 did not validate the candidate.", "a".repeat(40));
    expect(kind).toBe("technical");
    const report = { author: "github-actions[bot]", body: notice, createdAt: "2026-12-18T10:00:00Z" };
    expect(reportedBlockKind([report], "2026-12-18T10:00:00Z", [report.author])).toBe("technical");
    expect(notice).toContain("<!-- factory:block:technical -->");
    expect(notice).toContain(`<!-- factory:diagnosis:${"a".repeat(40)}:`);
    expect(notice).not.toContain("has not been classified");
    expect(notice).not.toContain("/factory resume");
    expect(blockNotice("unknown", "Cabeda")).toContain("has not been classified");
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
  it("names the head the hold is about, so a decision block cannot go stale silently", () => {
    expect(blockNotice("decision", "Cabeda", question, "head abc1234, mergeable=CONFLICTING")).toContain("head abc1234, mergeable=CONFLICTING");
    expect(blockNotice("technical", "Cabeda", undefined, "head abc1234")).toContain("head abc1234");
    expect(blockNotice("technical", "Cabeda")).not.toContain("State when this hold was posted");
  });
  it("ignores reports older than 60s and chooses the latest report by timestamp", () => {
    const at = "2026-01-03T10:00:00Z";
    const author = "github-actions[bot]";
    const report = (body: string, createdAt: string) => ({ body, author, createdAt });
    expect(latestBlockReport([report("<!-- factory:block:decision -->\nold", "2026-01-03T09:57:00Z")], at, [author])).toBeUndefined();
    expect(latestBlockReport([report("<!-- factory:block:decision -->\ntoo-old", "2026-01-03T09:58:59Z")], at, [author])).toBeUndefined();
    expect(latestBlockReport([report("<!-- factory:block:decision -->\nexact", "2026-01-03T09:59:00Z")], at, [author])?.body)
      .toContain("<!-- factory:block:decision -->");
    expect(latestBlockReport([report("<!-- factory:block:technical -->\nwithin", "2026-01-03T09:59:01Z")], at, [author])?.body)
      .toContain("technical");
    const earlier = report("<!-- factory:block:decision -->\nearlier", "2026-01-03T09:59:50Z");
    const later = report("<!-- factory:block:technical -->\nlater", "2026-01-03T10:00:00Z");
    const middle = report("<!-- factory:block:unknown -->\nmiddle", "2026-01-03T09:59:55Z");
    expect(latestBlockReport([earlier, later, middle], at, [author])?.body).toContain("later");
  });

  it("normalises run URLs and delivery suffixes before fingerprinting failures", () => {
    expect(failureFingerprint("x https://a/runs/1")).toBe(failureFingerprint("x https://b/runs/2"));
    expect(failureFingerprint("branch factory/59-x-delivery-48788536363 failed"))
      .toBe(failureFingerprint("branch factory/59-x-delivery-48788536364 failed"));
    expect(failureFingerprint("same message")).not.toBe(failureFingerprint("different message"));
  });

  it("parks a Change on a named blocker Issue and reads the latest one back", () => {
    expect(blockedByMarker(2244)).toBe("<!-- factory:blocked-by:#2244 -->");
    expect(latestBlockedBy(["nothing here", blockedByMarker(9), `again ${blockedByMarker(12)}`])).toBe(12);
    expect(latestBlockedBy(["no marker", undefined, null])).toBeNull();
    // Writers filter: a stranger pointing a held Change at a closed Issue
    // must not be read as its blocker.
    const writers = new Set(["convocarados-factory[bot]"]);
    expect(latestBlockedBy([
      { body: blockedByMarker(44), author: "outside-contributor" },
      { body: blockedByMarker(45), author: "convocarados-factory[bot]" },
    ], writers)).toBe(45);
    expect(latestBlockedBy([{ body: blockedByMarker(44), author: "outside-contributor" }], writers)).toBeNull();
  });
});
