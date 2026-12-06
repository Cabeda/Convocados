import { readFileSync } from "node:fs";
import { env } from "node:process";
import { URL } from "node:url";

export function loadConfig(file = env.FACTORY_CONFIG ?? new URL("../../factory.json", import.meta.url)) {
  return JSON.parse(readFileSync(file, "utf8"));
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
