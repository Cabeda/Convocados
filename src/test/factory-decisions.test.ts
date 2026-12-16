import { describe, expect, it } from "vitest";
import { roleLogin } from "../../scripts/factory/config.mjs";
import { activeAttempts } from "../../scripts/factory/decisions.ts";
describe("owner decision authorisation", () => {
  it("renews the attempt budget only after an exact command from the configured owner", () => {
    const old = { body: "factory: attempt <review>" };
    const other = { body: "/factory resume", author: { login: "stranger" } };
    expect(activeAttempts([old, other, old], "Cabeda")).toHaveLength(3);
    expect(activeAttempts([old, { ...other, author: { login: "Cabeda" } }, old], "Cabeda")).toEqual([old]);
    expect(activeAttempts([old, { ...other, body: "Please /factory resume", author: { login: "Cabeda" } }], "Cabeda")).toHaveLength(2);
  });
  it("does not let a stranger-supplied malformed unblocked ack reset the attempt window", () => {
    const attempt = { body: "factory: attempt <review>" };
    const body = "<!-- factory:unblocked: -->";
    const result = activeAttempts([attempt, { body, author: { login: "stranger" } }], "Cabeda");
    expect(result).toHaveLength(2);
    expect(result[0]).toBe(attempt);
  });
  it("renews on acks authored with bare or app-prefixed publisher logins", () => {
    const attempt = { body: "factory: attempt <review>" };
    const janitor = roleLogin("janitor").replace(/\[bot\]$/, "");
    for (const login of ["github-actions", `app/${janitor}`]) {
      expect(activeAttempts([attempt, { body: "<!-- factory:unblocked:44 -->", author: { login } }], "Cabeda")).toEqual([]);
    }
  });
});
