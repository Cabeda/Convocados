import { readFileSync } from "node:fs";

export interface RegistryPage { route: string; source: string }
export interface RegistryState { name: string; route: string; source: string; prepare?: string }
export interface DesignSystemRegistry {
  web: { pages: RegistryPage[]; states: RegistryState[]; redirects: RegistryPage[] };
}

export function loadDesignSystemRegistry(): DesignSystemRegistry {
  return JSON.parse(readFileSync(new URL("../src/theme/design-system.json", import.meta.url), "utf8")) as DesignSystemRegistry;
}

export function routeFromSource(source: string): string {
  return source.slice("src/pages".length, -".astro".length).replace(/\/index$/, "") || "/";
}

export function reviewNameForRoute(route: string): string {
  return (route.split("?")[0] ?? route).slice(1).replaceAll("/", "--").replace(/[\[\]]/g, "") || "landing";
}

export function isAnonymousRoute(pattern: string): boolean {
  const pathname = pattern.split("?")[0] ?? pattern;
  return /^(\/$|\/(docs|auth|invite|prototype)(\/|$)|\/(public|privacy|terms)$)/.test(pathname);
}

export function isSupportedPrepareCommand(command: string): boolean {
  return command === "signin-password" ||
    command === "dashboard-create" ||
    (command.startsWith("settle-tab:") && command.length > "settle-tab:".length);
}
