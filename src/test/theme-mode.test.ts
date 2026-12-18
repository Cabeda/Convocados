import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  applyThemeMode,
  COLOR_SCHEME_PROPERTY,
  installThemeMode,
  isThemeMode,
  prefersDarkTheme,
  readAppliedThemeMode,
  readStoredThemeMode,
  resolveThemeMode,
  THEME_MODE_ATTRIBUTE,
  themeModeInitScript,
} from "../lib/themeMode";
import { SECURITY_HEADERS } from "../lib/securityHeaders";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeRoot(initial: string | null = null) {
  const props: Record<string, string> = {};
  let attr = initial;
  const element = {
    style: {
      setProperty: (name: string, value: string) => {
        props[name] = value;
      },
    },
    setAttribute: (name: string, value: string) => {
      attr = value;
    },
    getAttribute: (name: string) => (name === THEME_MODE_ATTRIBUTE ? attr : null),
  };
  return { element, props, get attr() { return attr; } };
}

type InitOptions = {
  stored?: string | null;
  storageThrows?: boolean;
  prefersDark?: boolean;
  matchMedia?: "ok" | "missing" | "throws";
};

/** Call the self-contained installer directly so its branches are instrumented. */
function runInstall(options: InitOptions = {}) {
  const root = makeRoot();
  vi.stubGlobal("document", { documentElement: root.element });
  const win: {
    localStorage: { getItem(key: string): string | null };
    matchMedia?: (query: string) => { matches: boolean };
  } = {
    localStorage: {
      getItem: () => {
        if (options.storageThrows) throw new Error("storage blocked");
        return options.stored ?? null;
      },
    },
  };
  if (options.matchMedia !== "missing") {
    win.matchMedia = options.matchMedia === "throws"
      ? () => { throw new Error("matchMedia unavailable"); }
      : () => ({ matches: options.prefersDark === true });
  }
  vi.stubGlobal("window", win);
  installThemeMode();
  return { colorScheme: root.props[COLOR_SCHEME_PROPERTY], theme: root.attr };
}

describe("theme mode resolution", () => {
  it("recognises only the two supported modes", () => {
    expect(isThemeMode("light")).toBe(true);
    expect(isThemeMode("dark")).toBe(true);
    expect(isThemeMode("sepia")).toBe(false);
    expect(isThemeMode(null)).toBe(false);
  });

  it("reads a saved choice and treats corrupt or blocked storage as no choice", () => {
    expect(readStoredThemeMode({ getItem: () => "dark" })).toBe("dark");
    expect(readStoredThemeMode({ getItem: () => "light" })).toBe("light");
    expect(readStoredThemeMode({ getItem: () => "sepia" })).toBeNull();
    expect(readStoredThemeMode({ getItem: () => null })).toBeNull();
    expect(readStoredThemeMode({ getItem: () => { throw new Error("blocked"); } })).toBeNull();
    expect(readStoredThemeMode(null)).toBeNull();
    expect(readStoredThemeMode(undefined)).toBeNull();
  });

  it("reads the OS dark preference safely", () => {
    expect(prefersDarkTheme(() => ({ matches: true }))).toBe(true);
    expect(prefersDarkTheme(() => ({ matches: false }))).toBe(false);
    expect(prefersDarkTheme(() => { throw new Error("boom"); })).toBe(false);
    expect(prefersDarkTheme(null)).toBe(false);
    expect(prefersDarkTheme(undefined)).toBe(false);
  });

  it("gives the saved choice precedence over the OS preference", () => {
    expect(resolveThemeMode("dark", false)).toBe("dark");
    expect(resolveThemeMode("light", true)).toBe("light");
    expect(resolveThemeMode(null, true)).toBe("dark");
    expect(resolveThemeMode(null, false)).toBe("light");
  });
});

describe("applying the resolved scheme", () => {
  it("sets both the effective colour scheme and the attribute the provider adopts", () => {
    const root = makeRoot();
    applyThemeMode(root.element, "dark");
    expect(root.props[COLOR_SCHEME_PROPERTY]).toBe("dark");
    expect(root.attr).toBe("dark");
    expect(readAppliedThemeMode(root.element)).toBe("dark");

    applyThemeMode(root.element, "light");
    expect(root.props[COLOR_SCHEME_PROPERTY]).toBe("light");
    expect(root.attr).toBe("light");
    expect(readAppliedThemeMode(root.element)).toBe("light");
  });

  it("returns no applied mode when the element is missing or holds no valid value", () => {
    expect(readAppliedThemeMode(null)).toBeNull();
    expect(readAppliedThemeMode(undefined)).toBeNull();
    expect(readAppliedThemeMode(makeRoot("sepia").element)).toBeNull();
  });
});

describe("pre-hydration install", () => {
  it("applies a saved Dark choice ahead of a light OS preference", () => {
    expect(runInstall({ stored: "dark", prefersDark: false })).toEqual({ colorScheme: "dark", theme: "dark" });
  });

  it("applies a saved Light choice ahead of a dark OS preference", () => {
    expect(runInstall({ stored: "light", prefersDark: true })).toEqual({ colorScheme: "light", theme: "light" });
  });

  it("uses the OS preference when no choice is saved", () => {
    expect(runInstall({ prefersDark: true })).toEqual({ colorScheme: "dark", theme: "dark" });
    expect(runInstall({ prefersDark: false })).toEqual({ colorScheme: "light", theme: "light" });
  });

  it("falls back to the OS preference for a corrupt value or blocked storage", () => {
    expect(runInstall({ stored: "sepia", prefersDark: true })).toEqual({ colorScheme: "dark", theme: "dark" });
    expect(runInstall({ storageThrows: true, prefersDark: true })).toEqual({ colorScheme: "dark", theme: "dark" });
  });

  it("stays light when matchMedia is missing or throws", () => {
    expect(runInstall({ matchMedia: "missing" })).toEqual({ colorScheme: "light", theme: "light" });
    expect(runInstall({ matchMedia: "throws", prefersDark: true })).toEqual({ colorScheme: "light", theme: "light" });
  });

  it("generates an inline script that resolves the same way in the browser", () => {
    expect(themeModeInitScript()).toBe(`(${installThemeMode.toString()})();`);
    const root = makeRoot();
    const run = new Function("document", "window", themeModeInitScript());
    run(
      { documentElement: root.element },
      { localStorage: { getItem: () => "dark" }, matchMedia: () => ({ matches: false }) }
    );
    expect(root.props[COLOR_SCHEME_PROPERTY]).toBe("dark");
    expect(root.attr).toBe("dark");
  });
});

describe("initial document declaration", () => {
  const layout = fs.readFileSync(path.join(process.cwd(), "src/layouts/BaseLayout.astro"), "utf8");
  const head = layout.slice(layout.indexOf("<head>"), layout.indexOf("</head>"));

  it("declares both colour schemes in the head", () => {
    expect(head).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it("declares support before the shell paint style so Safari cannot recolour controls", () => {
    expect(head.indexOf('name="color-scheme"')).toBeLessThan(head.indexOf("<style is:inline>"));
  });

  it("runs the shared pre-hydration script inline in the head", () => {
    expect(head).toContain('<script is:inline set:html={themeModeInitScript()}></script>');
  });

  it("paints the light shell before hydration for a saved Light choice", () => {
    expect(layout).toContain(
      'html[data-theme="light"], html[data-theme="light"] body { background-color: #f8faf6; color: #111412; }'
    );
    expect(layout).toContain("html, body { background-color: #111412; }");
  });
});

describe("CSP preserved for the inline theme script", () => {
  it("keeps every existing directive, including the inline script allowance", () => {
    expect(SECURITY_HEADERS["Content-Security-Policy"]).toBe([
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://maps.googleapis.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: https://*.tile.openstreetmap.org https://maps.googleapis.com https://maps.gstatic.com https://*.googleusercontent.com",
      "connect-src 'self' https://maps.googleapis.com",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "));
  });
});
