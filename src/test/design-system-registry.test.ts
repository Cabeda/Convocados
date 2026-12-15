import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { isAnonymousRoute, isSupportedPrepareCommand, reviewNameForRoute, routeFromSource } from "../../scripts/design-system-registry.ts";
import { describe, expect, it } from "vitest";

interface Surface { name: string; source: string }
interface SurfaceFile { route: string; source: string }
interface RegistryState { name: string; route: string; source: string; prepare?: string }
interface Registry {
  web: {
    pages: SurfaceFile[];
    states: RegistryState[];
    redirects: SurfaceFile[];
    components: string[];
  };
  android: { screens: Surface[]; components: string[] };
  wear: { screens: Surface[]; components: string[] };
  designSystem: { components: string[] };
}

const root = process.cwd();
const registry = JSON.parse(readFileSync(path.join(root, "src/theme/design-system.json"), "utf8")) as Registry;

function walk(dir: string, extension: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith(extension)) out.push(path.relative(root, full).replaceAll(path.sep, "/"));
    }
  };
  visit(dir);
  return out.sort();
}

const sorted = (values: string[]) => [...values].sort();
const listedSources = (entries: SurfaceFile[]) => sorted(entries.map((entry) => entry.source));

describe("design-system registry", () => {
  it("registers every tracked Astro page and redirect as a true partition", () => {
    const actual = walk(path.join(root, "src/pages"), ".astro");
    const pageSources = registry.web.pages.map(({ source }) => source);
    const redirectSources = registry.web.redirects.map(({ source }) => source);
    expect(listedSources([...registry.web.pages, ...registry.web.redirects])).toEqual(actual);
    expect(pageSources.length + redirectSources.length).toBe(actual.length);
    expect(pageSources.some((source) => redirectSources.includes(source))).toBe(false);
    expect(new Set(pageSources).size).toBe(pageSources.length);
    expect(new Set(redirectSources).size).toBe(redirectSources.length);
  });

  it("derives each page and redirect route from its Astro source, including the landing page", () => {
    for (const entry of [...registry.web.pages, ...registry.web.redirects]) {
      expect(entry.route, entry.source).toBe(routeFromSource(entry.source));
    }
    expect(registry.web.pages.find(({ source }) => source === "src/pages/index.astro")?.route).toBe("/");
    expect(reviewNameForRoute("/")).toBe("landing");
    expect(new Set(registry.web.pages.map(({ route }) => route)).size).toBe(registry.web.pages.length);
    expect(new Set(registry.web.redirects.map(({ route }) => route)).size).toBe(registry.web.redirects.length);
  });

  it("gives every page and state a unique review target, existing source and valid prepare command", () => {
    const sources = new Set(walk(path.join(root, "src/pages"), ".astro"));
    const states = registry.web.states;
    expect(new Set(states.map(({ name }) => name)).size).toBe(states.length);
    expect(new Set(states.map(({ route, prepare }) => `${route}::${prepare ?? ""}`)).size).toBe(states.length);
    expect(states.every(({ source }) => sources.has(source))).toBe(true);
    expect(registry.web.pages.every(({ source }) => sources.has(source))).toBe(true);
    expect(registry.web.redirects.every(({ source }) => sources.has(source))).toBe(true);
    for (const state of states) {
      if (state.prepare !== undefined) expect(isSupportedPrepareCommand(state.prepare), state.name).toBe(true);
    }
  });

  it("keeps query-string states in the anonymous review context", () => {
    expect(isAnonymousRoute("/")).toBe(true);
    expect(isAnonymousRoute("/public")).toBe(true);
    expect(isAnonymousRoute("/public?view=table")).toBe(true);
    expect(isAnonymousRoute("/public?view=map")).toBe(true);
    expect(isAnonymousRoute("/prototype")).toBe(true);
    expect(isAnonymousRoute("/dashboard?view=table")).toBe(false);
    expect(registry.web.states.filter(({ name }) => name.startsWith("public-")).every(({ route }) => isAnonymousRoute(route))).toBe(true);
  });

  it("tracks every React component source", () => {
    expect(registry.web.components).toEqual(walk(path.join(root, "src/components"), ".tsx"));
    expect(new Set(registry.web.components).size).toBe(registry.web.components.length);
  });

  it("tracks every Android production screen and shared component", () => {
    const screenSources = walk(path.join(root, "android-app/app/src/main/java/dev/convocados/ui/screen"), "Screen.kt");
    expect(sorted([...new Set(registry.android.screens.map(({ source }) => source))])).toEqual(screenSources);
    expect(new Set(registry.android.screens.map(({ name }) => name)).size).toBe(registry.android.screens.length);
    expect(registry.android.components).toEqual(walk(path.join(root, "android-app/app/src/main/java/dev/convocados/ui/components"), ".kt"));
  });

  it("tracks every Wear screen, supporting component and design-system source", () => {
    const wearRoot = path.join(root, "android-app/wear/src/main/java/dev/convocados/wear/ui/screen");
    const actualScreens = walk(wearRoot, ".kt").filter((file) => file.endsWith("Screen.kt"));
    const actualComponents = walk(wearRoot, ".kt").filter((file) => !file.endsWith("Screen.kt") && !file.endsWith("ViewModel.kt"));
    expect(sorted(registry.wear.screens.map(({ source }) => source))).toEqual(actualScreens);
    expect(new Set(registry.wear.screens.map(({ name }) => name)).size).toBe(registry.wear.screens.length);
    expect(registry.wear.components).toEqual(actualComponents);
    expect(registry.designSystem.components).toEqual(walk(path.join(root, "android-app/design-system/src/main"), ".kt"));
  });

  it("keeps the generated Android design-system catalog in sync", () => {
    expect(() => execFileSync(process.execPath, ["scripts/sync-design-system-catalog.mjs", "--check"])).not.toThrow();
  });
});
