import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pickLenses } from "../../scripts/factory/pick-lenses.mjs";

describe("pickLenses (factory PR expert selection)", () => {
  it("picks ux first for a UI-heavy diff (web component + Android screen + api)", () => {
    const picked = pickLenses([
      "src/components/PlayerProgressCard.tsx",
      "src/components/UserProfilePage.tsx",
      "src/pages/api/me/stats.ts",
      "src/lib/playerProgress.ts",
      "android-app/app/src/main/java/dev/convocados/ui/screen/stats/StatsScreen.kt",
      "android-app/app/src/main/res/values/strings.xml",
    ]);
    expect(picked).toEqual(["ux", "qa", "architecture"]);
  });

  it("picks security for auth/server-only changes", () => {
    expect(pickLenses(["src/lib/auth.server.ts", "src/pages/api/auth/callback.ts"])).toContain("security");
  });

  it("ranks qa above architecture/sre when tests and workflows change together", () => {
    // The shape of the picker Change itself: src/test/** triggers qa, which
    // outranks architecture and sre in priority order.
    expect(pickLenses([
      "src/test/factory-pick-lenses.test.ts",
      ".github/workflows/factory-reviewer.yml",
    ])).toEqual(["qa", "tester", "devops"]);
  });

  it("picks product for docs-only changes", () => {
    expect(pickLenses(["docs/some-guide.md"])).toEqual(["product"]);
  });

  it("picks devops, architecture and sre for workflow changes", () => {
    expect(pickLenses([".github/workflows/factory-reviewer.yml"])).toEqual(["devops", "architecture", "sre"]);
  });

  it("caps at three lenses by priority however much matches", () => {
    const picked = pickLenses([
      "src/components/X.tsx",
      "src/lib/auth.server.ts",
      "src/pages/api/me/stats.ts",
      "prisma/schema.prisma",
      "docs/x.md",
    ]);
    expect(picked).toHaveLength(3);
    expect(picked[0]).toBe("ux");
  });

  it("returns nothing for paths no lens claims", () => {
    expect(pickLenses(["README.md", "LICENSE"])).toEqual([]);
    expect(pickLenses([])).toEqual([]);
  });

  it("CLI reads paths on stdin and prints space-separated lenses", () => {
    const out = execFileSync(process.execPath, [resolve("scripts/factory/pick-lenses.mjs")], {
      input: "src/components/X.tsx\nsrc/pages/api/me/stats.ts\n",
      encoding: "utf8",
    }).trim();
    expect(out).toBe("ux qa");
  });
});
