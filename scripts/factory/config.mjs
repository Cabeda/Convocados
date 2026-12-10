import { existsSync, readFileSync, statSync } from "node:fs";
import { env } from "node:process";
import { extname, join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { parseSimpleYaml } from "./factory-yaml.mjs";
import { parseModelChain } from "./model-chain.mjs";

/**
 * Factory configuration, in precedence order (highest first):
 *
 *   1. FACTORY_* environment variables. GitHub repository variables reach the
 *      loader this way — workflows bind `vars.FACTORY_*` into the job env —
 *      so deployment-specific values (and anything secret-adjacent) never
 *      need to be committed. See applyFactoryEnvOverrides for the mappings.
 *   2. factory.yaml (or factory.yml) at the project root — the canonical
 *      committed policy, reviewed like code. Parsed by the dependency-free
 *      subset parser in factory-yaml.mjs because several factory jobs run
 *      with no install step.
 *   3. factory.json at the project root — legacy fallback for checkouts and
 *      FACTORY_CONFIG targets that still speak JSON.
 *   4. No implicit defaults: the file must be complete, as factory.json was.
 *
 * When this loader itself lives in an extracted runtime checkout (Mordecai
 * consumed as a submodule under .factory-runtime/), the consumer root — the
 * process cwd — wins over the runtime's own root, so the consumer's
 * factory.yaml is found without setting FACTORY_CONFIG.
 *
 * FACTORY_CONFIG (env or the explicit file argument) selects the file — or a
 * directory, resolved by the same yaml-before-json rule — and wins over the
 * project-root lookup. File format follows the extension.
 */
const CONFIG_NAMES = ["factory.yaml", "factory.yml", "factory.json"];
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function resolveConfigFile(file, sourceEnv) {
  const isDirectory = (path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  };
  const existingInDirectory = (directory) => {
    for (const name of CONFIG_NAMES) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) return candidate;
    }
    return undefined;
  };
  const inDirectory = (directory) => existingInDirectory(directory) ?? join(directory, CONFIG_NAMES[0]);

  const explicit = file ?? sourceEnv.FACTORY_CONFIG;
  if (explicit) return isDirectory(explicit) ? inDirectory(explicit) : explicit;
  return existingInDirectory(process.cwd()) ?? inDirectory(ROOT);
}

const present = (value) => value !== undefined && String(value).trim() !== "";

function parseCount(sourceEnv, name, minimum) {
  const raw = String(sourceEnv[name]).trim();
  if (!/^\d+$/.test(raw) || Number.parseInt(raw, 10) < minimum) {
    throw new Error(`Invalid ${name}: expected an integer >= ${minimum}, got "${sourceEnv[name]}"`);
  }
  return Number.parseInt(raw, 10);
}

/**
 * Layer 1: FACTORY_* env overrides on top of the loaded file config.
 * Empty values count as unset (unbound GitHub variables arrive as "").
 * FACTORY_MODEL_CHAIN replaces the whole chain; FACTORY_MODEL then replaces
 * only its head, so a deployment can pin today's primary while the committed
 * fallbacks stay in place.
 */
export function applyFactoryEnvOverrides(config, sourceEnv = env) {
  config.runtime ??= {};
  config.limits ??= {};

  if (present(sourceEnv.FACTORY_MODEL_CHAIN)) {
    const entries = String(sourceEnv.FACTORY_MODEL_CHAIN).split(",").map((entry) => entry.trim());
    try {
      parseModelChain(entries);
    } catch (error) {
      throw new Error(`Invalid FACTORY_MODEL_CHAIN: ${error instanceof Error ? error.message : String(error)}`);
    }
    config.runtime.modelChain = entries;
  }

  if (present(sourceEnv.FACTORY_MODEL)) {
    const model = String(sourceEnv.FACTORY_MODEL).trim();
    try {
      parseModelChain([model]);
    } catch (error) {
      throw new Error(`Invalid FACTORY_MODEL: ${error instanceof Error ? error.message : String(error)}`);
    }
    const rest = parseModelChain(config.runtime.modelChain ?? [model]).slice(1);
    config.runtime.modelChain = [model, ...rest.map((entry) => `${entry.providerID}/${entry.id}`)];
  }

  if (present(sourceEnv.FACTORY_CONCURRENT_CHANGES)) {
    config.limits.concurrentChanges = parseCount(sourceEnv, "FACTORY_CONCURRENT_CHANGES", 1);
  }
  if (present(sourceEnv.FACTORY_ATTEMPTS_PER_TASK)) {
    config.limits.attemptsPerTask = parseCount(sourceEnv, "FACTORY_ATTEMPTS_PER_TASK", 1);
  }
  if (present(sourceEnv.FACTORY_ISSUES_PER_DAY)) {
    config.limits.issuesPerDay = parseCount(sourceEnv, "FACTORY_ISSUES_PER_DAY", 0);
  }
  if (present(sourceEnv.FACTORY_OWNER)) {
    config.owner = String(sourceEnv.FACTORY_OWNER).trim();
  }

  return config;
}

export function loadConfig(file, sourceEnv = env) {
  const target = resolveConfigFile(file, sourceEnv);
  const text = readFileSync(target, "utf8");
  const extension = extname(String(target)).toLowerCase();
  const config = extension === ".yaml" || extension === ".yml" ? parseSimpleYaml(text) : JSON.parse(text);
  return applyFactoryEnvOverrides(config, sourceEnv);
}

export function resolveRole(config, role) {
  if (!Object.hasOwn(config.roles, role)) throw new Error(`Unknown role ${role}`);
  const identity = config.roles[role].identity ?? config.identity;
  const account = config.identities[identity];
  if (!account || !/^[\w-]+\[bot\]$/.test(account.login)) throw new Error(`Unknown identity ${identity}`);
  return { identity, login: account.login };
}

export function roleLogin(role) {
  return resolveRole(loadConfig(), role).login;
}

/** Keep contributor administration aligned with the active role registry. */
export function claAllowlist(config = loadConfig()) {
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(config.owner ?? "")) throw new Error("Invalid CLA owner");
  const accounts = Object.keys(config.roles).map(role => resolveRole(config, role).login);
  return [...new Set([
    config.owner, "GitHub", "web-flow", "dependabot[bot]", "github-actions[bot]", "renovate[bot]",
    // Historical commits still belong to the previous factory installation.
    "convocarados-factory[bot]", "convocados-factory[bot]", ...accounts,
  ])].join(",");
}
