import { readFileSync } from "node:fs";

export function loadConfig() {
  return JSON.parse(readFileSync(new URL("../../factory.json", import.meta.url), "utf8"));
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
