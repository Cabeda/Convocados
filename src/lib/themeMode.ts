/**
 * The one answer to "which theme is active?", shared by the pre-hydration
 * Astro shell and the React provider. Safari 27.3 Adaptive Dark Mode recolors
 * pages that do not declare `color-scheme`, so the shell declares both schemes
 * and pins the effective one to the resolved MUI mode before first paint.
 */
export type ThemeMode = "light" | "dark";

export const THEME_MODE_STORAGE_KEY = "themeMode";

type GetItem = (key: string) => string | null;
type MatchMedia = (query: string) => { matches: boolean };

/**
 * A saved Light/Dark choice wins; otherwise the OS preference decides.
 * Self-contained on purpose: its source is serialised into the shell script.
 */
export function resolveThemeMode(stored: string | null, prefersDark: boolean): ThemeMode {
  if (stored === "light" || stored === "dark") return stored;
  return prefersDark ? "dark" : "light";
}

/** Read the saved choice, tolerating storage blocked by private mode. */
export function readStoredThemeMode(getItem?: GetItem): string | null {
  try {
    const read = getItem ?? (typeof localStorage === "undefined" ? undefined : (key: string) => localStorage.getItem(key));
    return read ? read(THEME_MODE_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

/** OS preference, defaulting to Light when matchMedia is unavailable. */
export function osPrefersDark(matchMedia?: MatchMedia): boolean {
  try {
    const query = matchMedia
      ?? (typeof window === "undefined" || typeof window.matchMedia !== "function"
        ? undefined
        : (mediaQuery: string) => window.matchMedia(mediaQuery));
    return query ? Boolean(query("(prefers-color-scheme: dark)").matches) : false;
  } catch {
    return false;
  }
}

/** Adopt the mode the shell already applied before hydration. */
export function initialThemeMode(): ThemeMode {
  if (typeof document === "undefined") return "light";
  const applied = document.documentElement.style.getPropertyValue("color-scheme");
  if (applied === "light" || applied === "dark") return applied;
  return resolveThemeMode(readStoredThemeMode(), osPrefersDark());
}

/** Pin the document's effective scheme to the current MUI theme. */
export function applyDocumentThemeMode(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty("color-scheme", mode);
}

/** Persist a toggle; in-memory mode still works if storage is blocked. */
export function persistThemeMode(mode: ThemeMode): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);
  } catch {
    // Private mode can block writes; the chosen theme still applies this session.
  }
}

/**
 * Inline <head> script for BaseLayout.astro. It embeds the source of the same
 * resolver and applier React uses, so the two cannot drift. No CSP change is
 * needed: the existing script-src/style-src already allow 'unsafe-inline'.
 */
export function preHydrationThemeScript(): string {
  return `(function(){var s=null;try{s=localStorage.getItem(${JSON.stringify(THEME_MODE_STORAGE_KEY)})}catch(e){}
var d=false;try{d=!!(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches)}catch(e){}
var m=(${resolveThemeMode.toString()})(s,d);(${applyDocumentThemeMode.toString()})(m);})();`;
}
