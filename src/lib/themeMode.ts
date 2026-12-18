/**
 * The one answer to "which colour scheme is in effect?".
 *
 * Safari 27.3 Adaptive Dark Mode recolours documents that do not declare their
 * supported colour schemes. `BaseLayout` declares `light dark` and runs the
 * inline script generated below before first paint; `ThemeModeProvider` adopts
 * that already-applied value after hydration and re-applies it on toggle. The
 * document and MUI therefore resolve the choice once, in this module, and can
 * never disagree.
 */

export type ThemeMode = "light" | "dark";

export const THEME_MODE_STORAGE_KEY = "themeMode";
export const THEME_MODE_ATTRIBUTE = "data-theme";
export const COLOR_SCHEME_PROPERTY = "color-scheme";

interface StorageLike {
  getItem(key: string): string | null;
}

interface MatchMediaLike {
  (query: string): { matches: boolean };
}

/** Only the parts of an element the theme seam touches (DOM in the app, fakes in tests). */
interface ThemeRoot {
  style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
}

export function isThemeMode(value: string | null): value is ThemeMode {
  return value === "light" || value === "dark";
}

/** A saved Light/Dark choice; corrupt or unavailable storage is treated as no choice. */
export function readStoredThemeMode(storage: StorageLike | null | undefined): ThemeMode | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(THEME_MODE_STORAGE_KEY);
    return isThemeMode(value) ? value : null;
  } catch {
    return null;
  }
}

/** Missing or throwing matchMedia means "no OS dark preference". */
export function prefersDarkTheme(matchMedia: MatchMediaLike | null | undefined): boolean {
  if (!matchMedia) return false;
  try {
    return matchMedia("(prefers-color-scheme: dark)").matches === true;
  } catch {
    return false;
  }
}

/** Saved choice wins; otherwise the OS preference; otherwise Light. */
export function resolveThemeMode(stored: ThemeMode | null, prefersDark: boolean): ThemeMode {
  return stored ?? (prefersDark ? "dark" : "light");
}

/** Make the document's effective scheme match the MUI theme, including native controls. */
export function applyThemeMode(root: ThemeRoot, mode: ThemeMode): void {
  root.style.setProperty(COLOR_SCHEME_PROPERTY, mode);
  root.setAttribute(THEME_MODE_ATTRIBUTE, mode);
}

/** Read the value the pre-hydration script already applied to <html>. */
export function readAppliedThemeMode(root: ThemeRoot | null | undefined): ThemeMode | null {
  if (!root) return null;
  const value = root.getAttribute(THEME_MODE_ATTRIBUTE);
  return isThemeMode(value) ? value : null;
}

/**
 * Body of the pre-hydration script. It must stay self-contained: it is
 * stringified into an inline <script> by BaseLayout, where no imports exist.
 */
export function installThemeMode(): void {
  const root = document.documentElement;
  let mode = "light";
  let saved = false;
  try {
    const stored = window.localStorage.getItem("themeMode");
    if (stored === "light" || stored === "dark") {
      mode = stored;
      saved = true;
    }
  } catch {
    // Storage can be blocked in private mode; fall back to the OS preference.
  }
  if (!saved) {
    try {
      mode = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      // A missing or throwing matchMedia is not a reason to break first paint.
    }
  }
  root.style.setProperty("color-scheme", mode);
  root.setAttribute("data-theme", mode);
}

/** The exact inline script BaseLayout injects into <head>. */
export function themeModeInitScript(): string {
  return `(${installThemeMode.toString()})();`;
}
