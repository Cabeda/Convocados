import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { CLOSING_KEYWORD, hasClosingKeyword } from "../check-pr-closing-keyword.mjs";

type Command = (command: string, args: string[]) => string;
const execute: Command = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Consumer-declared caches only: validate every literal path before restoring any. */
export function cleanGenerated(paths: unknown, base: string, run: Command = execute): void {
  if (!Array.isArray(paths) || paths.length > 20 || paths.some(p => typeof p !== "string" || !p || p.length > 300 ||
    isAbsolute(p) || /^[a-z]:/i.test(p) || p.includes("\\") || [...p].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    p.split("/").some(part => ["", ".", "..", ".git"].includes(part.toLowerCase())))) {
    throw new Error("Generated paths must be bounded repository-relative literal files");
  }
  for (const path of paths) {
    const mode = run("git", ["--literal-pathspecs", "ls-tree", "--format=%(objectmode)", base, "--", path]).trim();
    if (!["100644", "100755"].includes(mode)) throw new Error(`Generated path must be a tracked regular base file: ${path}`);
  }
  if (paths.length) run("git", ["--literal-pathspecs", "restore", `--source=${base}`, "--staged", "--worktree", "--", ...paths]);
}

interface RepairTarget { repository: string; pr: number; head: string }
/** Markdown stays data; only the trusted write job publishes it, before the head push. */
export function repairBody(dir: string, target: RepairTarget, run: Command = execute, publish = false): void {
  if (!/^[\w.-]+\/[\w.-]+$/.test(target.repository) || !Number.isSafeInteger(target.pr) || target.pr < 1 || !/^[a-f\d]{40}$/.test(target.head)) throw new Error("Invalid repair target");
  const file = join(dir, "pr-body.md");
  if (!lstatSync(dir).isDirectory() || !lstatSync(file).isFile() || lstatSync(file).size > 60_000) throw new Error("Repair body must be a bounded regular file");
  const body = readFileSync(file, "utf8");
  const previous = JSON.parse(run("gh", ["pr", "view", String(target.pr), "--repo", target.repository, "--json", "body,headRefOid"]));
  if (previous.headRefOid !== target.head) throw new Error("Repair head changed before body publication");
  const references = (text: string) => [...new Set([...text.matchAll(new RegExp(CLOSING_KEYWORD.source, "gi"))].map(match => match[0].match(/#\d+\b/)![0]))].sort();
  const before = references(previous.body ?? ""), after = references(body);
  // A Change that closes no Issue is routine factory work (a slice of a
  // larger Issue stays open). It used to fail here, which left PR Links Issue
  // red until the owner applied `no-issue` by hand (#2256, #2260). The
  // trusted publisher now applies that label itself — scoped to exactly this
  // case: the previous body closed nothing either, so nothing is hidden.
  const closesNothing = before.length === 0 && after.length === 0 && !hasClosingKeyword(body);
  if (!closesNothing && (!hasClosingKeyword(body) || !before.length || JSON.stringify(before) !== JSON.stringify(after)) ||
    // Case-insensitive: the section headings are the check, not their casing.
    // Every factory body in the wild says `## Merge danger`, so an exact-case
    // guard threw away complete rounds and parked the Change (#2247).
    ["Summary", "Evidence", "Merge Danger"].some(section => !new RegExp(`^## ${section}\\s*$`, "mi").test(body))) {
    throw new Error("Repair body must keep Summary/Evidence/Merge Danger and existing closing references");
  }
  if (publish) {
    run("gh", ["pr", "edit", String(target.pr), "--repo", target.repository, "--body-file", file]);
    if (closesNothing) run("gh", ["pr", "edit", String(target.pr), "--repo", target.repository, "--add-label", "no-issue"]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = process.argv[2];
  if (action === "clean-generated") cleanGenerated(JSON.parse(process.env.FACTORY_GENERATED_PATHS ?? "[]"), process.env.FACTORY_GENERATED_BASE ?? "origin/main");
  else if (["check-body", "publish-body"].includes(action)) repairBody(process.env.HANDOFF_DIR ?? ".factory-handoff", JSON.parse(process.env.REPAIR_STATE ?? "null"), execute, action === "publish-body");
  else throw new Error("Usage: round-publication.ts clean-generated|check-body|publish-body");
}
