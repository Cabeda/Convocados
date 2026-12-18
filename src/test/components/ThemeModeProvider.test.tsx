import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeModeProvider, useThemeMode } from "~/components/ThemeModeProvider";

function Probe() {
  const { mode, toggleMode } = useThemeMode();
  return (
    <div>
      <span data-testid="mode">{mode}</span>
      <button onClick={toggleMode}>Toggle</button>
    </div>
  );
}

function renderProvider() {
  return render(
    <ThemeModeProvider>
      <Probe />
    </ThemeModeProvider>
  );
}

function mode() {
  return screen.getByTestId("mode").textContent;
}

function osPrefersDark(matches: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: matches && query.includes("dark"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  osPrefersDark(false);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ThemeModeProvider", () => {
  it("adopts the scheme the inline script already applied before hydration", () => {
    document.documentElement.setAttribute("data-theme", "dark");
    renderProvider();
    expect(mode()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("lets a saved choice win over the OS preference", () => {
    localStorage.setItem("themeMode", "light");
    osPrefersDark(true);
    renderProvider();
    expect(mode()).toBe("light");
  });

  it("uses the OS preference when nothing is saved", () => {
    osPrefersDark(true);
    renderProvider();
    expect(mode()).toBe("dark");
  });

  it("falls back to light for a corrupt saved value", () => {
    localStorage.setItem("themeMode", "sepia");
    osPrefersDark(false);
    renderProvider();
    expect(mode()).toBe("light");
  });

  it("flips MUI mode, document scheme and persisted value on toggle, and flips back", () => {
    document.documentElement.setAttribute("data-theme", "light");
    osPrefersDark(true);
    renderProvider();
    expect(mode()).toBe("light");

    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(mode()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("themeMode")).toBe("dark");

    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(mode()).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem("themeMode")).toBe("light");
  });

  it("does not break the theme when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    renderProvider();
    expect(mode()).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "Toggle" }));
    expect(mode()).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });
});
