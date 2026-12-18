import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  THEME_MODE_STORAGE_KEY,
  resolveThemeMode,
  readStoredThemeMode,
  osPrefersDark,
  initialThemeMode,
  applyDocumentThemeMode,
  persistThemeMode,
  preHydrationThemeScript,
} from "../lib/themeMode";
import { SECURITY_HEADERS } from "../lib/securityHeaders";

/**
 * Run the exact string that BaseLayout.astro injects into <head>, with a fake
 * browser. The inline shell must resolve the same mode React does, before any
 * island hydrates and even when storage or matchMedia is unavailable.
 */
function runShellScript(
  stored: string | null,
  prefersDark: boolean,
  options: { storageThrows?: boolean; matchMediaThrows?: boolean; noMatchMedia?: boolean } = {},
): string {
  const properties: Record<string, string> = {};
  const style = {
    setProperty: (name: string, value: string) => { properties[name] = value; },
    getPropertyValue: (name: string) => properties[name] ?? "",
  };
  const document = { documentElement: { style } };
  const localStorage = {
    getItem: (key: string) => {
      if (options.storageThrows) throw new Error("storage blocked");
      expect(key).toBe(THEME_MODE_STORAGE_KEY);
      return stored;
    },
  };
  const matchMedia = options.noMatchMedia
    ? undefined
    : (query: string) => {
        if (options.matchMediaThrows) throw new Error("matchMedia blocked");
        expect(query).toBe("(prefers-color-scheme: dark)");
        return { matches: prefersDark };
      };
  const window = { matchMedia };
  new Function("localStorage", "window", "document", preHydrationThemeScript())(localStorage, window, document);
  return style.getPropertyValue("color-scheme");
}

describe("theme mode resolution (shared by the shell and React)", () => {
  it("lets a saved Light choice beat a dark OS preference", () => {
    expect(resolveThemeMode("light", true)).toBe("light");
    expect(runShellScript("light", true)).toBe("light");
  });

  it("lets a saved Dark choice beat a light OS preference", () => {
    expect(resolveThemeMode("dark", false)).toBe("dark");
    expect(runShellScript("dark", false)).toBe("dark");
  });

  it("uses the OS preference when nothing is saved", () => {
    expect(resolveThemeMode(null, true)).toBe("dark");
    expect(resolveThemeMode(null, false)).toBe("light");
    expect(runShellScript(null, true)).toBe("dark");
    expect(runShellScript(null, false)).toBe("light");
  });

  it("ignores a corrupt saved value and falls back to the OS preference", () => {
    expect(resolveThemeMode("blue", true)).toBe("dark");
    expect(resolveThemeMode("blue", false)).toBe("light");
    expect(runShellScript("blue", false)).toBe("light");
  });

  it("falls back to Light when storage is blocked or matchMedia is missing/throws", () => {
    expect(runShellScript(null, true, { storageThrows: true })).toBe("dark");
    expect(runShellScript(null, true, { noMatchMedia: true })).toBe("light");
    expect(runShellScript(null, true, { matchMediaThrows: true })).toBe("light");
    expect(readStoredThemeMode(() => { throw new Error("blocked"); })).toBeNull();
    expect(osPrefersDark(() => { throw new Error("blocked"); })).toBe(false);
    expect(osPrefersDark()).toBe(false); // no window on the server
  });

  it("reads and writes the shared preference key without crashing when storage is blocked", () => {
    expect(readStoredThemeMode((key) => (key === THEME_MODE_STORAGE_KEY ? "dark" : null))).toBe("dark");
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem });
    persistThemeMode("dark");
    expect(setItem).toHaveBeenCalledWith(THEME_MODE_STORAGE_KEY, "dark");
    vi.stubGlobal("localStorage", { setItem: () => { throw new Error("blocked"); } });
    expect(() => persistThemeMode("light")).not.toThrow();
    vi.stubGlobal("localStorage", undefined); // no localStorage on the server
    expect(readStoredThemeMode()).toBeNull();
    expect(() => persistThemeMode("light")).not.toThrow();
    vi.unstubAllGlobals();
  });

  it("keeps the server render on Light when there is no document", () => {
    expect(initialThemeMode()).toBe("light");
    expect(() => applyDocumentThemeMode("dark")).not.toThrow();
  });

  afterEach(() => vi.unstubAllGlobals());
});

describe("initial document declaration (BaseLayout.astro)", () => {
  const layout = fs.readFileSync(path.join(process.cwd(), "src/layouts/BaseLayout.astro"), "utf8");

  it("declares both supported colour schemes in the initial document", () => {
    expect(layout).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it("applies the resolved scheme before hydration and before the shell paint", () => {
    expect(layout).toMatch(/<script is:inline set:html=\{preHydrationThemeScript\(\)\}\s*\/>/);
    const declaration = layout.indexOf('<meta name="color-scheme"');
    const script = layout.indexOf("preHydrationThemeScript()");
    const paint = layout.indexOf("<style is:inline>");
    const body = layout.indexOf("<body>");
    expect(declaration).toBeGreaterThan(-1);
    expect(script).toBeGreaterThan(declaration);
    expect(paint).toBeGreaterThan(script);
    expect(body).toBeGreaterThan(paint);
  });

  it("does not need an external script, nonce or hash for the inline theme logic", () => {
    const script = layout.match(/<script is:inline set:html=\{preHydrationThemeScript\(\)\}\s*\/>/);
    expect(script).not.toBeNull();
    expect(script![0]).not.toMatch(/\s(src|nonce|integrity)=/);
  });
});

describe("Content Security Policy survives the pre-hydration theme logic", () => {
  it("still permits the inline script and style the shell uses", () => {
    const csp = SECURITY_HEADERS["Content-Security-Policy"];
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).not.toMatch(/script-src[^;]*'nonce-/);
    expect(csp).not.toMatch(/script-src[^;]*'sha/);
  });
});
