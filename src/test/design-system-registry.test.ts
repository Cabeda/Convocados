import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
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
  it("registers every tracked Astro page and redirect, and no missing source", () => {
    const actual = walk(path.join(root, "src/pages"), ".astro");
    expect(listedSources([...registry.web.pages, ...registry.web.redirects])).toEqual(actual);
    expect(registry.web.pages.map(({ route }) => route).some((route) => registry.web.redirects.some((r) => r.route === route))).toBe(false);
    expect(new Set(registry.web.pages.map((p) => p.source)).size).toBe(registry.web.pages.length);
  });

  it("gives every page and state a unique review name or route and an existing source", () => {
    const sources = new Set(walk(path.join(root, "src/pages"), ".astro"));
    const states = registry.web.states;
    expect(new Set(states.map(({ name }) => name)).size).toBe(states.length);
    expect(states.every(({ source }) => sources.has(source))).toBe(true);
    expect(registry.web.pages.every(({ source }) => sources.has(source))).toBe(true);
    expect(registry.web.redirects.every(({ source }) => sources.has(source))).toBe(true);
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
