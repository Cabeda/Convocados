import { describe, expect, it } from "vitest";
import { resolveRole } from "../../scripts/factory/config.mjs";

const config = {
  identity: "master", identities: { master: { login: "master[bot]" }, reviewer: { login: "reviewer[bot]" } },
  roles: { implementer: {}, reviewer: { identity: "reviewer" } },
};
describe("factory identity selection", () => {
  it("defaults every role to the master while allowing individual overrides", () => {
    expect(resolveRole(config, "implementer")).toEqual({ identity: "master", login: "master[bot]" });
    expect(resolveRole(config, "reviewer").identity).toBe("reviewer");
  });
  it("rejects unknown roles and missing identities before minting credentials", () => {
    expect(() => resolveRole(config, "unknown")).toThrow("Unknown role");
    expect(() => resolveRole({ ...config, identity: "missing" }, "implementer")).toThrow("Unknown identity");
  });
});

describe("setup validation", () => {
  it("reports the single-bot approval deadlock before activating delivery", async () => {
    const { setupProblems } = await import("../../scripts/factory/doctor.mjs");
    const single = { ...config, roles: { ...config.roles, reviewer: {} } };
    expect(setupProblems(single, [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }])).toHaveLength(2);
    expect(setupProblems(single, [{ type: "required_status_checks", parameters: {
      required_status_checks: [{ context: "Factory Review", integration_id: 123 }],
    } }])).toEqual([]);
  });
});

