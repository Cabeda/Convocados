import console from "node:console";
import { stdin } from "node:process";
import { pathToFileURL } from "node:url";

/**
 * Deterministic expert selection for the per-PR Reviewer: changed paths in,
 * at most two `daily/*` lenses out. No model opinion about which experts to
 * run — the diff's shape decides, so the same Change always picks the same
 * lenses. Priority order doubles as the cap order: when everything matches,
 * ux and security are never the ones dropped.
 */
export const LENS_PRIORITY = ["ux", "security", "qa", "architecture", "sre", "product"];
export const MAX_LENSES = 2;

const RULES = {
  // What a player or organizer sees: web components/pages, Android UI + resources.
  ux: [/(^|\/)components\//, /\.astro$/, /android-app\/.*\/(ui|res)\//],
  // Reachable authz/token/injection surface: server-only modules and auth plumbing.
  security: [/(^|\/)auth/, /\.server\.(ts|mjs)$/, /(^|\/)middleware\./],
  // Contracts and the tests that pin them: API routes, e2e specs, unit tests.
  qa: [/^src\/pages\/api\//, /^e2e\//, /^src\/test\//],
  // Structure everything else stands on: shared libs, schema, factory + CI wiring.
  architecture: [/^src\/lib\//, /^prisma\//, /^scripts\/factory\//, /^\.github\/workflows\//, /(^|\/)package\.json$/],
  // How it runs in production: workflows, containers, deploy config, scheduler.
  sre: [/^\.github\//, /^Dockerfile/, /^fly\.toml$/, /^scheduler\//],
  // The mission-facing surface itself: docs and the constitution files.
  product: [/^docs\//, /^(CONTEXT|CODING_STANDARDS|AGENTS)\.md$/],
};

export function pickLenses(paths, cap = MAX_LENSES) {
  const triggered = LENS_PRIORITY.filter((lens) =>
    RULES[lens].some((pattern) => paths.some((p) => pattern.test(p))));
  return triggered.slice(0, cap);
}

if (argvIsMain()) {
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  const paths = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  console.log(pickLenses(paths).join(" "));
}

function argvIsMain() {
  return import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
}
