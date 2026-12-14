import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { matchDay } from "../theme/tokens";

describe("shared match-day design tokens", () => {
  it("uses a readable foreground on the featured surface in both themes", () => {
    const luminance = (hex: string) => [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    for (const { container, onContainer } of Object.values(matchDay.colors)) {
      const [dark, light] = [luminance(container), luminance(onContainer)].sort((a, b) => a - b);
      expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("ships the exact Kotlin snapshot from the same source used by web", () => {
    expect(() => execFileSync(process.execPath, ["scripts/sync-match-day-tokens.mjs", "--check"])).not.toThrow();
  });
});
