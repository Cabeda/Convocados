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
});
