/**
 * Play's edge-to-edge recommendation (release v3.205.0) flagged two things:
 * "edge-to-edge may not display for all users" and "deprecated APIs or
 * parameters for edge-to-edge".
 *
 * Both have one cause in this repo. `MainActivity` already calls
 * `enableEdgeToEdge()`, but `Theme.Convocados` still sets
 * `android:statusBarColor` and `android:navigationBarColor`. Those attributes are
 * deprecated from API 35, where edge-to-edge is enforced, and the runtime call
 * overrides them anyway — so they buy nothing and re-raise the warning. The
 * background stays, because that is what the splash and the window show before
 * Compose draws.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

const root = resolve(__dirname, "../..");
const theme = readFileSync(
  resolve(root, "android-app/app/src/main/res/values/themes.xml"),
  "utf8",
);
const mainActivity = readFileSync(
  resolve(root, "android-app/app/src/main/java/dev/convocados/MainActivity.kt"),
  "utf8",
);

describe("phone theme edge-to-edge", () => {
  it("sets no bar colours, which API 35 deprecates", () => {
    expect(theme).not.toMatch(/name="android:statusBarColor"/);
    expect(theme).not.toMatch(/name="android:navigationBarColor"/);
  });

  it("keeps the window background the splash and first frame paint", () => {
    expect(theme).toMatch(/name="android:windowBackground"/);
  });

  it("is edge-to-edge at runtime, which the theme can no longer be", () => {
    expect(mainActivity).toMatch(/enableEdgeToEdge\(\)/);
  });
});
