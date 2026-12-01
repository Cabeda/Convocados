import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const wake = readFileSync(new URL("../../scripts/factory/wake.sh", import.meta.url), "utf8");

describe("the heartbeat keeps the ready queue moving", () => {
  it("dispatches the factory for the OLDEST ready issue", () => {
    expect(wake).toContain("--label ready-for-agent");
    expect(wake).toContain("sort_by(.createdAt)");
    expect(wake).toContain('dispatch factory-issue.yml 1 -f issue="$ready_issue"');
  });

  it("leaves room for the admission cap instead of dispatching a batch", () => {
    // One queued run at a time: a second dispatch would replace the first.
    expect(wake).toMatch(/dispatch factory-issue\.yml 1 /);
  });

  it("says so when there is nothing to dispatch", () => {
    expect(wake).toContain("no ready Issue");
  });
});
