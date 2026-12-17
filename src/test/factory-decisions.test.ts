import { describe, expect, it } from "vitest";
import { roleLogin } from "../../scripts/factory/config.mjs";
import { activeAttempts, netAttempts, refundCount } from "../../scripts/factory/decisions.ts";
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

  it("counts attempts and refunds under bare and app-prefixed writer logins, windowed by resume", () => {
    const janitor = roleLogin("janitor").replace(/\[bot\]$/, "");
    const attempt = { body: "factory: attempt <review> (1/10)" };
    const refund = { body: "<!-- factory:attempt-refund -->" };
    expect(netAttempts([
      { ...attempt, author: { login: "github-actions" } },
      { ...refund, author: { login: `app/${janitor}` } },
    ], "Cabeda", "factory: attempt")).toBe(0);
    const resume = { body: "/factory resume", author: { login: "Cabeda" } };
    const writer = { login: "github-actions[bot]" };
    expect(refundCount([{ ...refund, author: writer }, resume], "Cabeda")).toBe(0);
    expect(refundCount([
      { ...refund, author: writer }, resume, { ...refund, author: writer },
    ], "Cabeda")).toBe(1);
  });
  it("renews on acks authored with bare or app-prefixed publisher logins", () => {
    const attempt = { body: "factory: attempt <review>" };
    const janitor = roleLogin("janitor").replace(/\[bot\]$/, "");
    for (const login of ["github-actions", `app/${janitor}`]) {
      expect(activeAttempts([attempt, { body: "<!-- factory:unblocked:44 -->", author: { login } }], "Cabeda")).toEqual([]);
    }
  });
});
