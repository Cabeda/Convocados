/**
 * The auto-merge decision, pinned.
 *
 * These are the conditions under which a machine merges a PR into a repo where
 * merging deploys. Each block is a way the answer went wrong before.
 */
import { roleLogin } from "../../scripts/factory/config.mjs";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BEHIND_BASE,
  decideAutomerge,
  decideFactoryMerge,
  authorFacts,
  explain,
  type FactoryFacts,
  isTwoWayDoor,
  REQUIRED_CHECKS,
  type Check,
  type PullRequestFacts,
} from "../../scripts/factory/automerge-eligibility";
import { latestSignedVerdict, signedVerifier, type ReviewEntry } from "../../scripts/factory/verdict-ledger";

const GREEN: Check[] = [
  { name: "CI", conclusion: "success" },
  { name: "Analyze (javascript-typescript)", conclusion: "success" },
  { name: "Typecheck", conclusion: "success" },
  { name: "Lint", conclusion: "success" },
  { name: "Dependency Audit", conclusion: "success" },
  { name: "Build", conclusion: "success" },
  { name: "PR Links Issue", conclusion: "success" },
];

function pr(overrides: Partial<PullRequestFacts> = {}): PullRequestFacts {
  return {
    number: 1,
    author: "dependabot[bot]",
    baseRefName: "main",
    headRefName: "dependabot/npm_and_yarn/thing-1.0.0",
    isDraft: false,
    mergeable: "MERGEABLE",
    commitsBehindBase: 0,
    labels: [],
    checks: GREEN,
    ...overrides,
  };
}

describe("a fully green dependency bump is eligible", () => {
  it("accepts it", () => {
    const verdict = decideAutomerge(pr());
    expect(verdict.reasons).toEqual([]);
    expect(verdict.eligible).toBe(true);
  });
});

describe("a human's Change is never auto-merged", () => {
  it("rejects a non-dependabot author", () => {
    const verdict = decideAutomerge(pr({ author: "Cabeda" }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toMatch(/always gets a human/);
  });

  it("rejects the factory's own bot author too", () => {
    // The Factory pushing its own Change and then merging it is the exact
    // self-approval loop branch protection exists to prevent.
    const verdict = decideAutomerge(pr({ author: "convocados-factory[bot]" }));
    expect(verdict.eligible).toBe(false);
  });
});

describe("the author is read the way `gh` reports it", () => {
  // `gh pr list --json author` prints Dependabot as `app/dependabot` with
  // `is_bot: true`. The predicate used to know only the REST spelling
  // (`dependabot[bot]`) and this file's fixture used the same one, so the suite
  // was green while no real Dependabot PR could ever match.
  const ghList = JSON.parse(
    '[{"number":1904,"author":{"id":"MDM6Qm90NDk2OTkzMzM=","is_bot":true,"login":"app/dependabot","name":""}}]',
  ) as Array<{ author: { login: string; is_bot: boolean } }>;

  it("accepts the real `gh pr list --json author` shape", () => {
    const verdict = decideAutomerge(pr(authorFacts(ghList[0].author)));
    expect(verdict.reasons).toEqual([]);
    expect(verdict.eligible).toBe(true);
  });

  it("still accepts the REST spelling", () => {
    expect(decideAutomerge(pr({ author: "dependabot[bot]" })).eligible).toBe(true);
  });

  it("accepts a bare `dependabot` only when GitHub says it is a bot", () => {
    expect(decideAutomerge(pr({ author: "dependabot", authorIsBot: true })).eligible).toBe(true);
    expect(decideAutomerge(pr({ author: "dependabot", authorIsBot: false })).eligible).toBe(false);
    expect(decideAutomerge(pr({ author: "dependabot" })).eligible).toBe(false);
  });

  it("does not take the factory App, or another app, for Dependabot", () => {
    const factory = authorFacts({ login: "app/convocarados-factory", is_bot: true });
    expect(decideAutomerge(pr(factory)).eligible).toBe(false);
    expect(decideAutomerge(pr(authorFacts({ login: "app/renovate", is_bot: true }))).eligible).toBe(false);
  });

  it("reads a missing author as unknown, never as Dependabot", () => {
    expect(authorFacts(null)).toEqual({ author: "unknown", authorIsBot: false });
    expect(decideAutomerge(pr(authorFacts(null))).eligible).toBe(false);
  });
});

describe("a missing gate is not a passing gate", () => {
  it("rejects when a required check never ran", () => {
    const checks = GREEN.filter((c) => c.name !== "Dependency Audit");
    const verdict = decideAutomerge(pr({ checks }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toMatch(/Dependency Audit.*never ran/);
  });

  it("rejects when a required check is still pending", () => {
    const checks = GREEN.map((c) => (c.name === "Lint" ? { name: c.name, conclusion: null } : c));
    const verdict = decideAutomerge(pr({ checks }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toMatch(/Lint.*has not completed/);
  });

  it("rejects on a non-success conclusion, including neutral", () => {
    for (const conclusion of ["failure", "cancelled", "timed_out", "neutral", "action_required", "skipped"]) {
      const checks = GREEN.map((c) => (c.name === "Build" ? { name: c.name, conclusion } : c));
      const verdict = decideAutomerge(pr({ checks }));
      expect(verdict.eligible, conclusion).toBe(false);
      expect(verdict.reasons.join(), conclusion).toMatch(/Build/);
    }
  });

  it("names every required check explicitly, so a rename cannot drop a gate", () => {
    // The two contexts the `main` rulesets genuinely require.
    expect(REQUIRED_CHECKS).toContain("CI");
    expect(REQUIRED_CHECKS).toContain("Analyze (javascript-typescript)");
    // The individual gates `CI` aggregates, named so a red member cannot hide
    // behind a green aggregate.
    expect(REQUIRED_CHECKS).toContain("Typecheck");
    expect(REQUIRED_CHECKS).toContain("Lint");
    expect(REQUIRED_CHECKS).toContain("Dependency Audit");
    expect(REQUIRED_CHECKS).toContain("Build");
  });

  it("does not require Coverage Gate, because it is skipped on dependency-only diffs", () => {
    // A dependency bump that changes no source cannot move coverage, so the
    // Coverage Gate job legitimately reports `skipped`. Requiring it would make
    // every Dependabot PR permanently ineligible and the policy dead on
    // arrival. Deliberately excluded, and pinned here so nobody adds it back
    // without meeting this problem.
    expect([...REQUIRED_CHECKS]).not.toContain("Coverage Gate");
  });
});

describe("a stale branch is not eligible (regression: #1256)", () => {
  it("rejects a PR that is behind base", () => {
    // #1256's lockfile predated the sharp override. Its CI was green because
    // the branch did not have the override; merging reverted the pin and put
    // Dependency Audit back to red on main.
    const verdict = decideAutomerge(pr({ commitsBehindBase: 12 }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toMatch(/12 commit\(s\) behind base/);
  });

  it("rejects a PR whose mergeability GitHub has not computed", () => {
    const verdict = decideAutomerge(pr({ mergeable: "UNKNOWN" }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toMatch(/UNKNOWN/);
  });

  it("rejects a conflicting PR", () => {
    expect(decideAutomerge(pr({ mergeable: "CONFLICTING" })).eligible).toBe(false);
  });
});

describe("anything a human is already handling is left alone", () => {
  it("rejects a draft", () => {
    expect(decideAutomerge(pr({ isDraft: true })).eligible).toBe(false);
  });

  it.each(["factory:blocked", "needs-human"])("rejects a Change labelled %s", (label) => {
    const verdict = decideAutomerge(pr({ labels: [label] }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join()).toContain(label);
  });

  it("tolerates unrelated labels", () => {
    expect(decideAutomerge(pr({ labels: ["dependencies", "factory:review"] })).eligible).toBe(true);
  });

  it("rejects a non-main base", () => {
    expect(decideAutomerge(pr({ baseRefName: "develop" })).eligible).toBe(false);
  });
});

describe("every failure is reported, not just the first", () => {
  it("lists all reasons", () => {
    const verdict = decideAutomerge(
      pr({ author: "Cabeda", isDraft: true, commitsBehindBase: 3, mergeable: "CONFLICTING" }),
    );
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.length).toBeGreaterThanOrEqual(4);
  });
});

describe("explain() is usable as an audit line", () => {
  it("names the PR and the verdict", () => {
    expect(explain(pr({ number: 42 }), decideAutomerge(pr({ number: 42 })))).toBe(
      "#42 (dependabot/npm_and_yarn/thing-1.0.0) — eligible",
    );
  });

  it("carries the reasons when not eligible", () => {
    const p = pr({ number: 7, commitsBehindBase: 1 });
    expect(explain(p, decideAutomerge(p))).toMatch(/not eligible: .*behind base/);
  });
});
// ── Factory Changes and the two-way door ────────────────────────────────────

const HEAD = "70d5e19ac8099eb60ba23386c24ca6aeb43a0617";
const SIG = "a".repeat(64);
const signed = (sha = HEAD) => `<!-- factory:reviewed:${sha}:${SIG} -->`;
/** The merge always passes a verifier; tests stand in for the HMAC. */
const verify = (_head: string, _verdict: string, signature: string) => signature === SIG;

function review(overrides: Partial<ReviewEntry> = {}): ReviewEntry {
  return {
    author: roleLogin("reviewer"),
    body: `No findings.\n<!-- factory:verdict:approve -->\n${signed()}`,
    createdAt: "2026-11-26T09:00:00Z",
    ...overrides,
  };
}

function factoryPr(overrides: Partial<FactoryFacts> = {}): FactoryFacts {
  return {
    number: 1800,
    author: roleLogin("implementer"),
    baseRefName: "main",
    headRefName: "factory/1708-work",
    headRefOid: HEAD,
    isDraft: false,
    mergeable: "MERGEABLE",
    commitsBehindBase: 0,
    labels: [],
    checks: [...GREEN, { name: "Factory Review", conclusion: "success" }],
    files: ["src/lib/roster.ts", "src/test/roster.test.ts"],
    reviews: [review()],
    verify,
    ...overrides,
  };
}

describe("a two-way door", () => {
  it("is a change to ordinary application code", () => {
    expect(isTwoWayDoor(["src/lib/roster.ts", "src/test/roster.test.ts"]).eligible).toBe(true);
  });

  it("is a notification sender, which is not a push credential", () => {
    // `push.server.ts` sends web-push; flagging the word alone made the bot's
    // own delivery Changes permanently unmergeable.
    expect(isTwoWayDoor(["src/lib/push.server.ts"]).eligible).toBe(true);
  });

  it.each([
    "prisma/migrations/20261126000000_add/migration.sql",
    "prisma/schema.prisma",
    "src/pages/api/auth/register.ts",
    "src/lib/auth.server.ts",
    // The first list called these two-way; the Reviewer named them by file.
    "src/lib/googleToken.server.ts",
    "src/lib/calendarToken.server.ts",
    "src/lib/cronAuth.server.ts",
    "src/lib/scheduler.server.ts",
    "scripts/backfill-scheduled-jobs.ts",
    "litestream.yml",
    // A Change that weakens the gate, or the rules that judge it.
    "scripts/factory/automerge-eligibility.ts",
    "scripts/factory/factory-merge-run.ts",
    ".opencode/agents/reviewer.md",
    ".github/workflows/factory-merge.yml",
    "AGENTS.md",
    "package.json",
    "fly.toml",
    "vitest.config.ts",
  ])("is not %s", (file) => {
    const door = isTwoWayDoor([file]);
    expect(door.eligible, file).toBe(false);
    expect(door.reasons[0]).toContain("one-way door");
  });
});

describe("the review a merge reads", () => {
  it("takes the newest review and its verdict", () => {
    expect(
      latestSignedVerdict([
        review({ body: `<!-- factory:verdict:refuse -->\n${signed()}` }),
        review({ body: `<!-- factory:verdict:approve -->\n${signed()}`, createdAt: "2026-11-26T10:00:00Z" }),
      ], { verify: null }),
    ).toMatchObject({ head: HEAD, signature: SIG, verdict: "approve" });
  });

  it("orders a comment after an older review by time, not by list", () => {
    // The bug: comments and reviews arrive in two lists, and concatenating them
    // read an older approval as the current word.
    expect(
      latestSignedVerdict([
        review({ body: `<!-- factory:verdict:approve -->\n${signed()}`, createdAt: "2026-11-26T09:00:00Z" }),
        review({ body: `<!-- factory:verdict:refuse -->\n${signed()}`, createdAt: "2026-11-26T09:05:00Z" }),
      ], { verify: null })?.verdict,
    ).toBe("refuse");
  });

  it("takes the last marker in a body, so quoting refuse does not approve", () => {
    expect(
      latestSignedVerdict([
        review({
          body: `I considered <!-- factory:verdict:approve --> and rejected it.\n<!-- factory:verdict:refuse -->\n${signed()}`,
        }),
      ], { verify: null })?.verdict,
    ).toBe("refuse");
  });

  it("ignores a marker from anyone but the factory App", () => {
    // Any GitHub user could comment the markers; the gate merged on the text.
    expect(
      latestSignedVerdict([review({ author: "random-user" })], { verify: null }),
    ).toBeNull();
    expect(latestSignedVerdict([review({ author: "Cabeda" })], { verify: null })).toBeNull();
  });

  it("ignores a marker whose signature does not verify", () => {
    // The Fixer shares the App's identity; the signature is the only thing it
    // cannot produce. An unverifiable approval must not merge.
    expect(latestSignedVerdict([review()], { verify: () => false })).toBeNull();
    expect(latestSignedVerdict([review()], { verify: () => true })?.verdict).toBe("approve");
  });

  it("rejects a refusal's signature replayed as an approval", () => {
    // The hole: signing only the head meant the same bytes approved a refusal.
    const key = "test-key";
    const sigOf = (verdict: string) =>
      createHmac("sha256", key).update(`${HEAD}|${verdict}`).digest("hex");
    const replayed = review({
      body: `<!-- factory:verdict:approve -->\n<!-- factory:reviewed:${HEAD}:${sigOf("refuse")} -->`,
    });
    expect(latestSignedVerdict([replayed], { verify: signedVerifier(key) })).toBeNull();

    const honest = review({
      body: `<!-- factory:verdict:approve -->\n<!-- factory:reviewed:${HEAD}:${sigOf("approve")} -->`,
    });
    expect(latestSignedVerdict([honest], { verify: signedVerifier(key) })?.verdict).toBe("approve");
  });

  it("returns null when nothing reviewed this Change", () => {
    expect(latestSignedVerdict([review({ body: "just a comment" })], { verify: null })).toBeNull();
  });
});

describe("decideFactoryMerge", () => {
  it("rejects the retired App even when its review signature is valid", () => {
    expect(latestSignedVerdict([review({ author: "convocarados-factory[bot]" })], { verify })).toBeNull();
    expect(decideFactoryMerge(factoryPr({ author: "convocarados-factory[bot]" })).eligible).toBe(false);
  });
  it("merges a green, approved, two-way factory Change", () => {
    expect(decideFactoryMerge(factoryPr())).toEqual({ eligible: true, reasons: [] });
  });

  it("accepts an approval that abbreviated the head", () => {
    const short = review({ body: `<!-- factory:verdict:approve -->\n${signed(HEAD.slice(0, 7))}` });
    expect(decideFactoryMerge(factoryPr({ reviews: [short] })).eligible).toBe(true);
  });

  it("refuses a Change the Reviewer refused", () => {
    const verdict = decideFactoryMerge(
      factoryPr({ reviews: [review({ body: `<!-- factory:verdict:refuse -->\n${signed()}` })] }),
    );
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("refuse");
  });

  it("refuses a Change whose only approval named an older head", () => {
    const verdict = decideFactoryMerge(
      factoryPr({ reviews: [review({ body: `<!-- factory:verdict:approve -->\n${signed("9999ffff")}` })] }),
    );
    expect(verdict.reasons.join(" ")).toContain("not the current head");
  });

  it("refuses a Change nobody reviewed", () => {
    expect(decideFactoryMerge(factoryPr({ reviews: [] })).reasons.join(" ")).toContain(
      "no review has named its head",
    );
  });

  it("refuses a one-way door even when green and approved", () => {
    const verdict = decideFactoryMerge(factoryPr({ files: ["prisma/schema.prisma"] }));
    expect(verdict.eligible).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("one-way door");
  });

  it.each(["factory:blocked", "needs-human"])("refuses anything the human has parked with %s", (label) => {
    expect(
      decideFactoryMerge(factoryPr({ labels: [label] })).reasons.join(" "),
    ).toContain(label);
  });

  it("refuses when no verifier is configured, rather than trusting an unsigned marker", () => {
    expect(decideFactoryMerge(factoryPr({ verify: undefined })).reasons.join(" ")).toContain(
      "no signature check",
    );
  });

  it("refuses a human's Change", () => {
    expect(decideFactoryMerge(factoryPr({ author: "Cabeda" })).reasons.join(" ")).toContain(
      "not the factory App",
    );
  });

  it("requires Factory Review even when every other check and the signed review pass", () => {
    const checks = factoryPr().checks.filter((check) => check.name !== "Factory Review");
    expect(decideFactoryMerge(factoryPr({ checks }))).toEqual({
      eligible: false,
      reasons: ['required check "Factory Review" never ran'],
    });
  });

  it.each([null, "failure", "cancelled", "skipped", "neutral"])(
    "rejects Factory Review with conclusion %s even with a signed approval",
    (conclusion) => {
      const checks = factoryPr().checks.map((check) =>
        check.name === "Factory Review" ? { ...check, conclusion } : check,
      );
      expect(decideFactoryMerge(factoryPr({ checks }))).toEqual({
        eligible: false,
        reasons: [conclusion === null
          ? 'required check "Factory Review" has not completed'
          : `required check "Factory Review" concluded ${conclusion}`],
      });
    },
  );

  it("requires PR Links Issue, which both rulesets do", () => {
    const checks = GREEN.filter((c) => c.name !== "PR Links Issue");
    const verdict = decideFactoryMerge(factoryPr({ checks }));
    expect(verdict.reasons.join(" ")).toContain("PR Links Issue");
  });

  it("names a stale base so the runner can update the branch", () => {
    const verdict = decideFactoryMerge(factoryPr({ commitsBehindBase: 2 }));
    expect(verdict.reasons.join(" ")).toContain(BEHIND_BASE);
  });
});

describe("the findings a re-run leaves", () => {
  it("reads the latest run of a check name, not the first in the list", () => {
    // A re-run puts two entries under one name; taking the first made the
    // decision depend on API order.
    const checks = [
      { name: "CI", conclusion: "success", completedAt: "2026-11-26T09:00:00Z" },
      { name: "CI", conclusion: "failure", completedAt: "2026-11-26T09:10:00Z" },
      ...GREEN.filter((c) => c.name !== "CI"),
    ];
    const verdict = decideFactoryMerge(factoryPr({ checks }));
    expect(verdict.reasons.join(" ")).toContain('required check "CI" concluded failure');
  });

  it("treats a push-credential and account-merge path as one-way", () => {
    for (const file of [
      "src/pages/api/events/[id]/push.ts",
      "src/pages/api/me/credentials.ts",
      "src/pages/api/me/api-keys.ts",
      "src/lib/invite.server.ts",
      "src/lib/merge.server.ts",
      "src/lib/mergeCapture.server.ts",
      "src/lib/backfillMergedIdentity.server.ts",
      "src/pages/api/events/[id]/merge-player.ts",
      "src/pages/api/events/[id]/purge-player.ts",
      "src/pages/api/me/account.ts",
      "src/pages/api/events/[id]/invites.ts",
      "src/lib/apiKey.server.ts",
      "src/pages/api/admin/audit.ts",
      ".factory-runtime",
      ".gitmodules",
      "factory-kit/src/config.ts",
      "factory.yaml",
      ".opencode",
      "scripts/factory",
      "factory-kit",
    ]) {
      expect(isTwoWayDoor([file]).eligible, file).toBe(false);
    }
  });
});
