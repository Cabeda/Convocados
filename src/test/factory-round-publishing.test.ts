/**
 * A body-only round must not move the Change's head.
 *
 * The old path committed `--allow-empty` so the push job had something to
 * publish, which changed the head and spent a full signed review on a tree
 * nobody touched. Publication is now bound to the head the ledger captured.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  path.join(process.cwd(), ".github/workflows/factory-fix-loop.yml"),
  "utf8",
);

describe("a round that only rewrites the Change body", () => {
  it("never moves the head to publish it", () => {
    expect(workflow).not.toContain("--allow-empty");
  });

  it("publishes against the captured head before any push", () => {
    const publish = workflow.indexOf("publish-body");
    const push = workflow.indexOf('git push origin "$BRANCH"');
    expect(publish).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(publish);
    expect(workflow).toContain(".factory-handoff/validated");
  });

  it("asks for the review the missing push event would have started", () => {
    // The body is what the reviewer judges for honesty; a body-only repair
    // that left a standing refusal would strand the Change on the same tree.
    expect(workflow).toContain("recheck=true");
    expect(workflow).toContain("gh workflow run factory-reviewer.yml");
    expect(workflow).toMatch(/recheck:\s*\n\s+needs: \[ledger, push\]/);
  });
});
