import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { GET as getFeatureFlags } from "~/pages/api/feature-flags";
import { featureFlags } from "~/lib/featureFlags";

afterEach(() => {
  delete process.env.FEATURE_PLAYER_HOME;
});

describe("feature flags", () => {
  it("defaults playerHome to off", () => {
    expect(featureFlags({})).toEqual({ playerHome: false });
  });

  it.each(["1", "true", "TRUE", "on", "yes", " true "])("parses %j as enabled", (value) => {
    expect(featureFlags({ FEATURE_PLAYER_HOME: value }).playerHome).toBe(true);
  });

  it.each(["0", "false", "off", "no", "banana"])("treats %j as disabled", (value) => {
    expect(featureFlags({ FEATURE_PLAYER_HOME: value }).playerHome).toBe(false);
  });

  it("serves the runtime flags endpoint without caching", async () => {
    process.env.FEATURE_PLAYER_HOME = "true";
    const response = await getFeatureFlags({} as never);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ flags: { playerHome: true } });
  });

  it("serves disabled when unset or explicitly false for rollback", async () => {
    delete process.env.FEATURE_PLAYER_HOME;
    await expect((await getFeatureFlags({} as never)).json()).resolves.toEqual({ flags: { playerHome: false } });
    process.env.FEATURE_PLAYER_HOME = "false";
    await expect((await getFeatureFlags({} as never)).json()).resolves.toEqual({ flags: { playerHome: false } });
  });

  it("parses the production fly.toml [env] table to the enabled flag", () => {
    const fly = readFileSync("fly.toml", "utf8");
    const envBlock = fly.split(/^\[env\]\n/m)[1]?.split(/^\[/m)[0] ?? "";
    const match = /^\s*FEATURE_PLAYER_HOME\s*=\s*"([^"]+)"/m.exec(envBlock);
    expect(match).not.toBeNull();
    expect(featureFlags({ FEATURE_PLAYER_HOME: match?.[1] }).playerHome).toBe(true);
    expect(readFileSync("src/pages/api/feature-flags.ts", "utf8")).not.toContain("prerender");
  });
});
