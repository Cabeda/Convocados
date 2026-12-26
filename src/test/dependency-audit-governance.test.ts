/**
 * The dependency-audit gate, pinned to overrides (GH-1126).
 *
 * `pnpm audit --audit-level high` exits 0 only because every open high/critical
 * advisory in the lockfile is resolved by an `overrides` entry in
 * pnpm-workspace.yaml. There is no `auditConfig.ignoreGhsas` block: an
 * exemption is a decision that outlives the reasoning behind it, so the fix
 * belongs in the override graph.
 *
 * What this guard guarantees:
 *   - The project's own audit reports nothing at high severity or above. A
 *     fresh high advisory with no override lands there, so the suite goes red
 *     the moment one appears and names the exact GHSA and package.
 *   - Every high-or-worse advisory the audit reports is resolved by an override
 *     pinning the package past the vulnerable range; no ignore entry can mask it.
 *   - The overrides declared in pnpm-workspace.yaml match the ones recorded in
 *     pnpm-lock.yaml, which is the graph `pnpm audit` actually reads.
 *   - Every override pins a concrete version floor, and every unscoped override
 *     pins all resolved copies in the lockfile past that floor.
 *
 * Only the two live gate assertions read the advisory feed. The override-graph
 * invariants and the classifier tests use fixed repository files and fake
 * advisories, so a new upstream advisory cannot bury the gate signal in
 * unrelated failures.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";

const root = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

interface AuditAdvisory {
  /** GitHub advisory id, as the audit's `github_advisory_id` names it. */
  ghsa: string;
  /** npm package the advisory is filed against. */
  package: string;
  severity: string;
  /** `vulnerable_versions`, e.g. "<= 2.0.1". */
  vulnerableRange: string;
  /** True when the finding sits in the dev/optional graph. */
  dev: boolean;
}

/** Severities the audit is run for; anything else is out of scope. */
const HIGH_OR_WORSE = new Set(["high", "critical"]);

const describeAdvisory = (advisory: AuditAdvisory) =>
  `${advisory.ghsa} (${advisory.package} ${advisory.vulnerableRange}, ${advisory.severity})`;

/**
 * Runs `pnpm audit --json --audit-level high` in [cwd] and parses stdout.
 *
 * pnpm exits non-zero as soon as it finds an advisory, so the exit code says
 * nothing about success: the JSON on stdout is the only signal, and its
 * absence is a failure, never an empty result.
 */
function runAudit(cwd: string): { advisories: AuditAdvisory[]; highCount: number } {
  const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(pnpm, ["audit", "--json", "--audit-level", "high"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout?.trim() ?? "";
  if (!stdout.startsWith("{")) {
    throw new Error(
      `pnpm audit printed no JSON in ${cwd} (exit ${result.status}): ${result.stderr?.slice(0, 500)}`,
    );
  }
  const parsed = JSON.parse(stdout) as {
    advisories: Record<string, Advisory>;
    metadata: { vulnerabilities: Record<string, number> };
  };
  return {
    advisories: Object.values(parsed.advisories).map((advisory) => ({
      ghsa: String(advisory.github_advisory_id),
      package: String(advisory.module_name),
      severity: String(advisory.severity),
      vulnerableRange: String(advisory.vulnerable_versions),
      dev: Boolean(advisory.findings?.[0]?.dev),
    })),
    highCount: parsed.metadata.vulnerabilities.high ?? 0,
  };
}

interface Advisory {
  github_advisory_id: string;
  module_name: string;
  severity: string;
  vulnerable_versions: string;
  findings?: { dev: boolean }[];
}

const workspaceRaw = read("pnpm-workspace.yaml");
const workspace = parseYaml(workspaceRaw) as { overrides?: Record<string, string> };
const overrides = workspace.overrides ?? {};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Only the `snapshots:` half of the lockfile records the resolved graph, so a
// scan there cannot wander into the `packages:` resolution catalogue.
const snapshotsAt = read("pnpm-lock.yaml").lastIndexOf("\nsnapshots:");
const graph = snapshotsAt === -1 ? "" : read("pnpm-lock.yaml").slice(snapshotsAt);

/** Every version pnpm resolved for a package; peer contexts can pin several. */
// A leaf snapshot has no dependency block, so pnpm writes `pkg@1.2.3: {}` —
// without the empty-body suffix this missed every dependency-free package
// (zod among them) and reported it as "left the graph".
const resolvedVersions = (name: string) =>
  [
    ...graph.matchAll(
      new RegExp(
        `^ {2}'?${escapeRegExp(name)}@(\\d+\\.\\d+\\.\\d+)(?:\\([^'\\n]*\\))?'?:(?: \\{\\})?$`,
        "gm",
      ),
    ),
  ].map((match) => match[1]);

const compareVersions = (a: string, b: string) => {
  const [aMaj, aMin, aPatch] = a.split(".").map(Number);
  const [bMaj, bMin, bPatch] = b.split(".").map(Number);
  return aMaj - bMaj || aMin - bMin || aPatch - bPatch;
};

/** The inclusive ceiling of a `<= X` / `< X` range, or null for other shapes. */
const vulnerableCeiling = (range: string) => /^<=?\s*(\d+\.\d+\.\d+)$/.exec(range.trim())?.[1] ?? null;

/** The floor an `overrides` value pins to: `'>=6.2.1'` or `'^8.23.0'` → "6.2.1"/"8.23.0". */
const overrideFloor = (value: string) => /[><=^~]*\s*(\d+\.\d+\.\d+)/.exec(value)?.[1] ?? null;

/** The package an override key targets, stripping any `@<version-selector>` suffix. */
const overridePackage = (key: string) => {
  const at = key.startsWith("@") ? key.indexOf("@", 1) : key.indexOf("@");
  return at === -1 ? key : key.slice(0, at);
};

/**
 * Whether an `overrides` entry already resolves this advisory by pinning the
 * package above the vulnerable range — in which case the registry stops
 * reporting it and no exemption is needed.
 */
function overrideResolves(advisory: AuditAdvisory, overrides: Record<string, string>): boolean {
  const ceiling = vulnerableCeiling(advisory.vulnerableRange);
  if (ceiling === null) return false;
  return Object.entries(overrides).some(([key, value]) => {
    if (key !== advisory.package && !key.startsWith(`${advisory.package}@`)) return false;
    const floor = overrideFloor(String(value));
    return floor !== null && compareVersions(floor, ceiling) > 0;
  });
}

/**
 * Whether an override pins *every* resolved copy past the vulnerable range.
 * A 4.x-only override leaves a 3.x peer copy open, so `overrideResolves` alone
 * would wrongly call the advisory resolved.
 */
function overrideResolvesEveryCopy(advisory: AuditAdvisory, overrides: Record<string, string>): boolean {
  if (!overrideResolves(advisory, overrides)) return false;
  const ceiling = vulnerableCeiling(advisory.vulnerableRange);
  if (ceiling === null) return false;
  const versions = resolvedVersions(advisory.package);
  return versions.length > 0 && versions.every((version) => compareVersions(version, ceiling) > 0);
}

/** How an advisory is accounted for, or "none" when nobody has decided anything. */
export function exemptionFor(
  advisory: AuditAdvisory,
  options: { overrides: Record<string, string>; ignoreGhsas: string[] },
): "override" | "ignore" | "none" {
  if (options.ignoreGhsas.includes(advisory.ghsa)) return "ignore";
  if (overrideResolves(advisory, options.overrides)) return "override";
  return "none";
}

/** The high-or-worse advisories nobody has made a decision about. */
export function unexemptedAdvisories(
  advisories: AuditAdvisory[],
  options: { overrides: Record<string, string>; ignoreGhsas: string[] },
): AuditAdvisory[] {
  return advisories
    .filter((advisory) => HIGH_OR_WORSE.has(advisory.severity))
    .filter((advisory) => exemptionFor(advisory, options) === "none");
}

/** An advisory the registry could plausibly hand back, for the unit cases. */
function fakeAdvisory(overrides: Partial<AuditAdvisory> = {}): AuditAdvisory {
  return {
    ghsa: "GHSA-zzzz-zzzz-zzzz",
    package: "extract-zip",
    severity: "high",
    vulnerableRange: "<= 2.0.1",
    dev: true,
    ...overrides,
  };
}

describe("dependency audit gate (GH-1126)", () => {
  // The live advisory feed. Only the two gate assertions below depend on it.
  const live = runAudit(root);

  it("reports nothing at high severity once the overrides are applied", () => {
    const unexempted = live.advisories.filter((advisory) => HIGH_OR_WORSE.has(advisory.severity));
    expect(
      unexempted.map(describeAdvisory),
      "a high advisory is open and exempted by nobody: pin the package past the vulnerable range " +
        "with an overrides entry in pnpm-workspace.yaml",
    ).toEqual([]);
    expect(live.highCount, "pnpm's high-severity count must agree with the advisory list").toBe(0);
  });

  it("exempts every high advisory the overrides do not resolve", () => {
    expect(
      unexemptedAdvisories(live.advisories, { overrides, ignoreGhsas: [] }).map(describeAdvisory),
      "the registry still reports these and no override resolves them",
    ).toEqual([]);
  });
});

// ── the override graph, on its own ────────────────────────────────────────

describe("override-graph invariants", () => {
  it("records the same overrides in the lockfile that the workspace declares", () => {
    // `pnpm audit` reads the lockfile, so a workspace override that never made
    // it into the lockfile fixes nothing.
    const lockfileRaw = read("pnpm-lock.yaml");
    const header = lockfileRaw.slice(0, lockfileRaw.indexOf("\nimporters:"));
    const lockfile = parseYaml(header) as { overrides?: Record<string, string> };
    expect(lockfile.overrides).toEqual(overrides);
  });

  it("resolves advisories with overrides, not ignoreGhsas exemptions", () => {
    expect(parseYaml(workspaceRaw)).not.toHaveProperty("auditConfig");
  });

  it("pins every override to a concrete floor and every unscoped copy past it", () => {
    for (const [key, value] of Object.entries(overrides)) {
      const floor = overrideFloor(String(value));
      expect(floor, `${key} must pin a concrete version floor, not a vague range`).toBeTruthy();
      // Version-scoped overrides deliberately leave other major lines alone
      // (e.g. brace-expansion@>=3.0.0 leaves the 1.x copy untouched).
      if (key !== overridePackage(key)) continue;
      const versions = resolvedVersions(key);
      expect(versions.length, `${key} left the graph`).toBeGreaterThan(0);
      expect(
        versions.every((version) => compareVersions(version, floor!) >= 0),
        `${key} resolves ${versions.join(", ")}, below override floor ${floor}`,
      ).toBe(true);
    }
  });
});

// ── the classification, on its own ────────────────────────────────────────

describe("override resolution", () => {
  it("resolves an advisory whose package is pinned past the vulnerable range", () => {
    expect(overrideResolves(fakeAdvisory(), { "extract-zip": ">=2.0.2" })).toBe(true);
    expect(overrideResolves(fakeAdvisory(), { "extract-zip@2": ">=2.0.2" })).toBe(true);
    expect(overrideResolves(fakeAdvisory(), { "extract-zip": ">=2.0.1" })).toBe(false);
    expect(overrideResolves(fakeAdvisory(), { "other-pkg": ">=2.0.2" })).toBe(false);
  });

  it("requires every resolved copy in the lockfile to be past the vulnerable range", () => {
    const wsOverride = { "ws@>=8.0.0 <8.23.0": "^8.23.0" };
    expect(
      overrideResolvesEveryCopy(fakeAdvisory({ package: "ws", vulnerableRange: "<= 8.23.0" }), wsOverride),
    ).toBe(true);
    expect(
      overrideResolvesEveryCopy(fakeAdvisory({ package: "ws", vulnerableRange: "<= 8.23.1" }), wsOverride),
    ).toBe(false);
  });
});

describe("exemptionFor", () => {
  it("accounts for an advisory an override pins past the vulnerable range", () => {
    const advisory = fakeAdvisory({ ghsa: "GHSA-aaaa-aaaa-aaaa" });
    expect(exemptionFor(advisory, { overrides: { "extract-zip": ">=2.0.2" }, ignoreGhsas: [] })).toBe(
      "override",
    );
  });

  it("accounts for an advisory the ignore list carries", () => {
    const advisory = fakeAdvisory({ ghsa: "GHSA-bbbb-bbbb-bbbb" });
    expect(exemptionFor(advisory, { overrides: {}, ignoreGhsas: ["GHSA-bbbb-bbbb-bbbb"] })).toBe(
      "ignore",
    );
  });

  it("flags an advisory that nobody has decided anything about", () => {
    const advisory = fakeAdvisory({ ghsa: "GHSA-cccc-cccc-cccc" });
    expect(exemptionFor(advisory, { overrides: {}, ignoreGhsas: [] })).toBe("none");
  });

  it("reports an injected high advisory into the set the guard checks", () => {
    // The negative case for the gate assertions: a brand-new high advisory
    // with no exemption is reported, not quietly dropped.
    const injected = fakeAdvisory({ ghsa: "GHSA-cccc-cccc-cccc", package: "left-pad" });
    expect(unexemptedAdvisories([injected], { overrides: {}, ignoreGhsas: [] })).toEqual([injected]);
  });

  it("does not report an injected advisory that carries an exemption", () => {
    const ignored = fakeAdvisory({ ghsa: "GHSA-cccc-cccc-cccc", package: "left-pad" });
    const overridden = fakeAdvisory({ ghsa: "GHSA-dddd-dddd-dddd", package: "extract-zip" });
    expect(
      unexemptedAdvisories([ignored, overridden], {
        overrides: { "extract-zip": ">=2.0.2" },
        ignoreGhsas: [ignored.ghsa],
      }),
    ).toEqual([]);
  });

  it("leaves advisories below high severity out of the gate set", () => {
    const moderate = fakeAdvisory({ severity: "moderate" });
    expect(unexemptedAdvisories([moderate], { overrides: {}, ignoreGhsas: [] })).toEqual([]);
  });

  it("reports nothing for an empty advisory list", () => {
    expect(unexemptedAdvisories([], { overrides, ignoreGhsas: [] })).toEqual([]);
  });
});
