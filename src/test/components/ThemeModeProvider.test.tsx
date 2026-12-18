import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ThemeModeProvider, useThemeMode } from "../../components/ThemeModeProvider";
import { preHydrationThemeScript } from "../../lib/themeMode";

/** Mirrors the shell's toggle affordance in ResponsiveLayout. */
function ThemeProbe() {
  const { mode, toggleMode } = useThemeMode();
  return <button onClick={toggleMode}>mode:{mode}</button>;
}

function currentScheme(): string {
  return document.documentElement.style.getPropertyValue("color-scheme");
}

function setOsPreference(dark: boolean): void {
  const matchMedia = (query: string) => ({
    matches: dark && query === "(prefers-color-scheme: dark)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: matchMedia });
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, writable: true, value: matchMedia });
}

/** Run the exact pre-hydration script the Astro shell injects. */
function runShellScript(): void {
  new Function(preHydrationThemeScript())();
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.style.removeProperty("color-scheme");
  setOsPreference(false);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ThemeModeProvider adopts the document's pre-hydration scheme", () => {
  it("honours a saved Light choice even when the OS prefers dark", () => {
    localStorage.setItem("themeMode", "light");
    setOsPreference(true);
    runShellScript();

    expect(currentScheme()).toBe("light");
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:light");
    expect(currentScheme()).toBe("light");
  });

  it("honours a saved Dark choice even when the OS prefers light", () => {
    localStorage.setItem("themeMode", "dark");
    runShellScript();

    expect(currentScheme()).toBe("dark");
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:dark");
  });

  it("starts from the OS preference with no saved choice", () => {
    setOsPreference(true);
    runShellScript();
    expect(currentScheme()).toBe("dark");

    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:dark");
  });

  it("reverts to Light with no saved choice and a light OS", () => {
    runShellScript();
    expect(currentScheme()).toBe("light");
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:light");
  });

  it("keeps the effective scheme aligned on toggle and survives a reload", () => {
    localStorage.setItem("themeMode", "light");
    runShellScript();
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    const toggle = screen.getByRole("button");

    fireEvent.click(toggle);
    expect(toggle.textContent).toBe("mode:dark");
    expect(currentScheme()).toBe("dark");
    expect(localStorage.getItem("themeMode")).toBe("dark");

    // A reload re-runs the shell script before the island hydrates.
    runShellScript();
    expect(currentScheme()).toBe("dark");

    fireEvent.click(toggle);
    expect(toggle.textContent).toBe("mode:light");
    expect(currentScheme()).toBe("light");
    expect(localStorage.getItem("themeMode")).toBe("light");
  });

  it("still resolves from storage when the shell script has not run", () => {
    localStorage.setItem("themeMode", "dark");
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:dark");
    expect(currentScheme()).toBe("dark");
  });

  it("still resolves from the OS with no shell script and no saved choice", () => {
    setOsPreference(true);
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:dark");
  });

  it("does not crash when the browser blocks storage reads and writes", () => {
    vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    runShellScript();
    render(<ThemeModeProvider><ThemeProbe /></ThemeModeProvider>);
    expect(screen.getByRole("button").textContent).toBe("mode:light");

    fireEvent.click(screen.getByRole("button"));
    expect(currentScheme()).toBe("dark");
  });
});
