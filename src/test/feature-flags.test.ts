import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET as getFeatureFlags } from "~/pages/api/feature-flags";
import { isFeatureFlagName, resolveFeatureFlags } from "~/lib/featureFlags";
import { getFeatureFlags as readFeatureFlags, listFeatureFlags, setFeatureFlag, setUserLabFeature } from "~/lib/featureFlags.server";

beforeEach(async () => {
  await prisma.userFeatureFlag.deleteMany();
  await prisma.featureFlag.deleteMany();
  await prisma.user.deleteMany({ where: { id: "flags-lab-user" } });
});

describe("feature flags", () => {
  it("defaults every known flag to off when no row exists", () => {
    expect(resolveFeatureFlags([])).toEqual({ playerHome: false, multiGroupJourney: false });
    expect(isFeatureFlagName("playerHome")).toBe(true);
    expect(isFeatureFlagName("unknown")).toBe(false);
  });

  it("maps persisted rows and ignores unknown names", () => {
    expect(resolveFeatureFlags([
      { name: "playerHome", enabled: true },
      { name: "retiredFlag", enabled: true },
    ])).toEqual({ playerHome: true, multiGroupJourney: false });
  });

  it("serves the runtime flags endpoint from the database without caching", async () => {
    const response = await getFeatureFlags({} as never);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ flags: { playerHome: false, multiGroupJourney: false } });

    await prisma.featureFlag.create({ data: { name: "playerHome", enabled: true, updatedBy: "admin-1" } });
    const enabled = await getFeatureFlags({} as never);
    await expect(enabled.json()).resolves.toEqual({ flags: { playerHome: true, multiGroupJourney: false } });
  });

  it("lets one user opt in without changing the global state", async () => {
    await prisma.user.create({
      data: { id: "flags-lab-user", name: "Lab User", email: "flags-lab@test.com", emailVerified: true },
    });
    await setUserLabFeature("flags-lab-user", "playerHome", true);
    expect(await readFeatureFlags("flags-lab-user")).toEqual({ playerHome: true, multiGroupJourney: false });
    expect(await readFeatureFlags()).toEqual({ playerHome: false, multiGroupJourney: false });
    expect(await readFeatureFlags("someone-else")).toEqual({ playerHome: false, multiGroupJourney: false });
  });

  it("keeps a flag on when an admin enables it globally", async () => {
    await prisma.user.create({
      data: { id: "flags-lab-user", name: "Lab User", email: "flags-lab@test.com", emailVerified: true },
    });
    await setFeatureFlag("playerHome", true, "admin-1");
    await setUserLabFeature("flags-lab-user", "playerHome", false);
    expect(await readFeatureFlags("flags-lab-user")).toEqual({ playerHome: true, multiGroupJourney: false });
  });

  it("lists and toggles flags with audit metadata", async () => {
    const before = await listFeatureFlags();
    expect(before).toEqual([
      { name: "playerHome", enabled: false, updatedAt: null, updatedBy: null },
      { name: "multiGroupJourney", enabled: false, updatedAt: null, updatedBy: null },
    ]);

    const enabled = await setFeatureFlag("playerHome", true, "admin-1");
    expect(enabled).toMatchObject({ name: "playerHome", enabled: true, updatedBy: "admin-1" });
    expect(enabled.updatedAt).toBeTruthy();
    expect(await readFeatureFlags()).toEqual({ playerHome: true, multiGroupJourney: false });

    const disabled = await setFeatureFlag("playerHome", false, "admin-2");
    expect(disabled).toMatchObject({ name: "playerHome", enabled: false, updatedBy: "admin-2" });
    expect(await readFeatureFlags()).toEqual({ playerHome: false, multiGroupJourney: false });
  });
});
