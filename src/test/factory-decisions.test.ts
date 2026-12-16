import { describe, expect, it } from "vitest";
import { activeAttempts } from "../../scripts/factory/decisions.ts";
describe("owner decision authorisation", () => {
  it("renews the attempt budget only after an exact command from the configured owner", () => {
    const old = { body: "factory: attempt <review>" };
    const other = { body: "/factory resume", author: { login: "stranger" } };
    expect(activeAttempts([old, other, old], "Cabeda")).toHaveLength(3);
    expect(activeAttempts([old, { ...other, author: { login: "Cabeda" } }, old], "Cabeda")).toEqual([old]);
    expect(activeAttempts([old, { ...other, body: "Please /factory resume", author: { login: "Cabeda" } }], "Cabeda")).toHaveLength(2);
  });
  it("does not let a stranger-supplied malformed unblocked ack suppress the pending handoff in --pending", () => {
    const body = "<!-- factory:unblocked: -->";
    expect(activeAttempts([{ body, author: { login: "github-actions[bot]" } }], "Cabeda")).toEqual([]);
  });
});
