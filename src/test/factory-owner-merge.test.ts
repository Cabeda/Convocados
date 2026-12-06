import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { REQUIRED_CHECKS, decideFactoryMerge, signedVerifier, type FactoryFacts } from "../../scripts/factory/automerge-eligibility.ts";
import { roleLogin } from "../../scripts/factory/config.mjs";
import { decideAdmission } from "../../scripts/factory/admission.ts";
import { handoffOwnerMerge } from "../../scripts/factory/owner-merge.ts";

const head = "a".repeat(40);
const signature = createHmac("sha256", "fixture-key").update(`${head}|approve`).digest("hex");
const facts = (overrides: Partial<FactoryFacts> = {}): FactoryFacts => ({
  number: 50, author: roleLogin("implementer"), baseRefName: "main", headRefName: "factory/40-fix", headRefOid: head,
  isDraft: false, mergeable: "MERGEABLE", commitsBehindBase: 0, labels: [], files: ["src/lib/payment.server.ts"],
  checks: [...REQUIRED_CHECKS, "Factory Review"].map(name => ({ name, conclusion: "success" })),
  reviews: [{ author: roleLogin("reviewer"), createdAt: "2026-12-06T00:00:00Z", body: `<!-- factory:verdict:approve -->\n<!-- factory:reviewed:${head}:${signature} -->` }],
  verify: signedVerifier("fixture-key"), ...overrides,
});
const options = { owner: "other-owner", repo: "other-owner/consumer" };

describe("owner-only merge handoff", () => {
  it("notifies and releases the active slot without changing merge eligibility", () => {
    const run = vi.fn((_args: string[]) => head);
    expect(handoffOwnerMerge(facts(), run, options)).toBe(true);
    expect(run.mock.calls.map(([args]) => args[1])).toEqual(["view", "comment", "--method"]);
    expect(run.mock.calls[1][0]).toContain(options.repo);
    expect(run.mock.calls[1][0].at(-1)).toContain("@other-owner");
    const labels = ["needs-human"];
    expect(decideFactoryMerge(facts({ labels })).eligible).toBe(false);
    const decision = decideAdmission({ candidate: 41, issues: [{ number: 41, createdAt: "2026-12-06T00:00:00Z", labels: [] }],
      openChanges: [{ number: 50, headRefName: "factory/40-fix", labels, updatedAt: "2026-12-06T00:00:00Z", isDraft: false }],
      maxInFlight: 1, activeHours: 2, now: "2026-12-06T00:01:00Z" });
    expect(decision.run).toBe(true);
  });
  it.each<Partial<FactoryFacts>>([
    { files: ["src/lib/roster.ts"] }, { isDraft: true }, { author: "human" }, { baseRefName: "release" },
    { headRefName: "feat/human" }, { mergeable: "CONFLICTING" }, { mergeable: "UNKNOWN" }, { commitsBehindBase: 2 },
    { labels: ["factory:blocked"] }, { reviews: [] }, { verify: undefined }, { verify: () => false },
    { headRefOid: "b".repeat(40) }, { checks: [] },
    { checks: facts().checks.map(c => ({ ...c, conclusion: "failure" })) },
  ])("leaves other blocks and ordinary two-way work alone: %j", override => {
    const run = vi.fn((_args: string[]) => head);
    expect(handoffOwnerMerge(facts(override), run, options)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
  it("keeps dry-run read-only and refuses a head that moved during collection", () => {
    const run = vi.fn((_args: string[]) => "b".repeat(40));
    expect(handoffOwnerMerge(facts(), run, { ...options, dryRun: true })).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(handoffOwnerMerge(facts(), run, options)).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });
  it("retries a failed label after notification without spamming, even if main moved", () => {
    let body = "";
    const first = (args: string[]) => {
      if (args[1] === "comment") body = args.at(-1)!;
      if (args[0] === "api") throw new Error("transient API failure");
      return head;
    };
    expect(() => handoffOwnerMerge(facts(), first, options)).toThrow("transient");
    const reviews = [...facts().reviews, { author: roleLogin("merger"), body, createdAt: "2026-12-06T00:01:00Z" }];
    const run = vi.fn((_args: string[]) => head);
    expect(handoffOwnerMerge(facts({ reviews, commitsBehindBase: 1 }), run, options)).toBe(true);
    expect(run.mock.calls.map(([args]) => args[1])).toEqual(["view", "--method"]);
    run.mockClear();
    expect(handoffOwnerMerge(facts({ reviews, labels: ["needs-human"] }), run, options)).toBe(true);
    expect(run.mock.calls.map(([args]) => args[1])).toEqual(["view"]);
    const forged = reviews.map(r => r.body === body ? { ...r, author: "someone-else" } : r);
    expect(handoffOwnerMerge(facts({ reviews: forged, commitsBehindBase: 1 }), run, options)).toBe(false);
  });
  it("does not label when notification failed; the next tick retries", () => {
    const run = vi.fn((args: string[]) => { if (args[1] === "comment") throw new Error("offline"); return head; });
    expect(() => handoffOwnerMerge(facts(), run, options)).toThrow("offline");
    expect(run.mock.calls.map(([args]) => args[1])).toEqual(["view", "comment"]);
    expect(handoffOwnerMerge(facts(), () => head, options)).toBe(true);
  });
});
