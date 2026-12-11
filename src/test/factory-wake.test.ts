import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const wake = readFileSync(new URL("../../scripts/factory/wake.sh", import.meta.url), "utf8");

describe("the heartbeat keeps the ready queue moving", () => {
  it("asks admission.ts which issues are admissible, and dispatches each one", () => {
    expect(wake).toContain("admission.ts --pick");
    expect(wake).toContain('gh workflow run factory-issue.yml --repo "$repo" --ref "$ref" -f issue="$ready_issue"');
  });

  it("dispatches up to the picker cap, not one issue per tick", () => {
    // --pick already bounds the batch by the free slots; the waiting cap
    // equals the pick count so issues 2..N are not refused by the queue check.
    expect(wake).toContain("picked_count=");
    expect(wake).not.toMatch(/dispatch factory-issue\.yml 1 /);
  });

  it("says so when there is nothing to dispatch, and reds when the picker fails", () => {
    expect(wake).toContain("no ready Issue");
    expect(wake).toContain("the picker failed");
    expect(wake).toContain('exit 1');
  });
});
