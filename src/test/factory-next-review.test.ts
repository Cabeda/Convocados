import { loadConfig, roleLogin } from "../../scripts/factory/config.mjs";
/**
 * A scheduled review must not re-read the same commit twice, and must re-read a
 * Change the moment it moves. Both rules live here so a wrong predicate cannot
 * ship green inside a workflow expression.
 *
 * It counts formal reviews, not only comments: the Reviewer posts a review, and
 * a picker that read `comments` only would re-review the same head forever.
 */
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { type ReviewCandidate, needsReview, pickReview } from "../../scripts/factory/next-review";

const HEAD = "aaaa1111bbbb2222";
const KEY = "test-key";

function sign(sha: string, verdict: string): string {
  return createHmac("sha256", KEY).update(`${sha}|${verdict}`).digest("hex");
}

beforeEach(() => {
  process.env.FACTORY_APP_KEY = KEY;
});

function entry(body: string, createdAt = "2026-11-26T09:00:00Z") {
  return { author: roleLogin("reviewer"), body, createdAt };
}

function pr(overrides: Partial<ReviewCandidate> = {}): ReviewCandidate {
  return {
    number: 1800,
    headRefName: "factory/1708-work",
    headRefOid: HEAD,
    entries: [],
    isCrossRepository: false,
    ...overrides,
  };
}

const reviewed = (sha: string) =>
  `<!-- factory:verdict:approve -->\n<!-- factory:reviewed:${sha}:${sign(sha, "approve")} -->`;

describe("needsReview", () => {
  it("is true for a Change nobody has read", () => {
    expect(needsReview(pr())).toBe(true);
  });

  it("is false once a review names this exact head", () => {
    expect(needsReview(pr({ entries: [entry(reviewed(HEAD))] }))).toBe(false);
  });

  it("is true again after a push, because the review named the old head", () => {
    expect(needsReview(pr({ entries: [entry(reviewed("9999ffff"))] }))).toBe(true);
  });

  it("ignores a marker from anyone but the factory App", () => {
    // A stranger could otherwise suppress review by posting the marker.
    const forged = { author: "random-user", body: reviewed(HEAD), createdAt: "2026-11-26T09:00:00Z" };
    expect(needsReview(pr({ entries: [forged] }))).toBe(true);
  });
});

describe("pickReview", () => {
  it("takes the oldest unreviewed factory Change", () => {
    const older = pr({ number: 1801 });
    const newer = pr({ number: 1802, headRefName: "factory/1709-work" });
    expect(pickReview([newer, older])?.number).toBe(1801);
  });

  it("reviews non-draft branches in this repository that need review", () => {
    expect(pickReview([pr({ headRefName: "fix/1788-monthly-clamp" })])?.number).toBe(1800);
    expect(pickReview([pr({ isDraft: true })])).toBeNull();
  });

  it("skips an older fork so it cannot starve repository Changes", () => {
    const fork = pr({ number: 1700, isCrossRepository: true });
    const local = pr({ number: 1800 });
    expect(pickReview([fork, local])?.number).toBe(1800);
    expect(pickReview([fork])).toBeNull();
  });

  it("requires evidence that the head belongs to this repository", () => {
    expect(pickReview([pr({ isCrossRepository: undefined })])).toBeNull();
  });

  it("requests and preserves repository metadata through the CLI", () => {
    const root = mkdtempSync(path.join(tmpdir(), "factory-review-picker-"));
    try {
      const bin = path.join(root, "bin");
      mkdirSync(bin);
      writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env node
const args = process.argv.slice(2);
const fields = args[args.indexOf('--json') + 1].split(',');
const candidates = [
  { number: 1700, headRefName: 'fork-fix', headRefOid: 'fork-head', isDraft: false, isCrossRepository: true, comments: [], reviews: [] },
  { number: 1800, headRefName: 'local-fix', headRefOid: 'local-head', isDraft: false, isCrossRepository: false, comments: [], reviews: [] }
];
console.log(JSON.stringify(candidates.map(pr => Object.fromEntries(fields.map(field => [field, pr[field]])))));
`, { mode: 0o700 });
      const output = path.join(root, "output");
      execFileSync(process.execPath, [path.join(process.cwd(), "scripts/factory/next-review.ts")], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_OUTPUT: output },
        stdio: "pipe",
      });
      expect(readFileSync(output, "utf8")).toBe(`pr=1800\nprs=[1800]\ncap=${loadConfig().limits.concurrentReviews}\n`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("skips a Change already reviewed at its head", () => {
    expect(pickReview([pr({ entries: [entry(reviewed(HEAD))] })])).toBeNull();
  });

  it("returns nothing when there is nothing open", () => {
    expect(pickReview([])).toBeNull();
  });
});
