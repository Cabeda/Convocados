import { describe, expect, it } from "vitest";
import { captureExitCode, captureSucceeded, type ScreenshotManifestEntry } from "../../scripts/screenshots-manifest.ts";

const base = new URL("http://localhost:4321");
const okEntry: ScreenshotManifestEntry = {
  name: "dashboard",
  url: "/dashboard",
  screenshot: "dashboard.png",
  status: 200,
  rendered: "http://localhost:4321/dashboard",
  pageErrors: [],
  hasVisibleContent: true,
  loading: false,
  mapMarkers: 0,
  horizontalOverflow: 0,
};

describe("screenshot manifest success", () => {
  it("accepts a complete capture", () => {
    expect(captureSucceeded(okEntry, base)).toBe(true);
  });

  it("rejects horizontal overflow", () => {
    expect(captureSucceeded({ ...okEntry, horizontalOverflow: 1 }, base)).toBe(false);
  });

  it("rejects missing layout measurements and loading chrome", () => {
    expect(captureSucceeded({ ...okEntry, horizontalOverflow: undefined }, base)).toBe(false);
    expect(captureSucceeded({ ...okEntry, loading: true }, base)).toBe(false);
  });

  it("requires markers for the map route and the expected pathname", () => {
    expect(captureSucceeded({ ...okEntry, name: "public-map" }, base)).toBe(false);
    expect(captureSucceeded({ ...okEntry, name: "public-map", mapMarkers: 1 }, base)).toBe(true);
    expect(captureSucceeded({ ...okEntry, rendered: "http://localhost:4321/auth/signin" }, base)).toBe(false);
  });

  it("maps a failed capture to a non-zero exit code", () => {
    expect(captureExitCode([true, true])).toBe(0);
    expect(captureExitCode([true, false])).toBe(1);
  });
});
