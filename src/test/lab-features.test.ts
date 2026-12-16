import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { GET, PUT } from "~/pages/api/me/lab-features";
import { GET as getPublicFeatureFlags } from "~/pages/api/feature-flags";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthHelpersServer>();
  return { ...actual, getSession: vi.fn() };
});

const mockGetSession = vi.mocked(getSession);

function ctx(body?: unknown, method = "GET", cookie?: string) {
  const request = new Request("http://localhost/api/me/lab-features", {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  return { request } as never;
}

async function seedUser(id: string, email: string) {
  await prisma.user.create({ data: { id, name: id, email, emailVerified: true } });
}

beforeEach(async () => {
  await prisma.userFeatureFlag.deleteMany();
  await prisma.featureFlag.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/me/lab-features", () => {
  it("returns 401 when signed out", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    expect((await GET(ctx())).status).toBe(401);
  });

  it("lists lab flags with global and user state without caching", async () => {
    await seedUser("u-lab", "lab@test.com");
    mockGetSession.mockResolvedValue({ user: { id: "u-lab" } } as never);
    const response = await GET(ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      flags: [
        { name: "playerHome", enabled: false, userEnabled: false, globalEnabled: false },
        { name: "multiGroupJourney", enabled: false, userEnabled: false, globalEnabled: false },
      ],
    });
  });
});

describe("PUT /api/me/lab-features", () => {
  beforeEach(async () => {
    await seedUser("u-lab", "lab@test.com");
  });

  it("returns 401 signed out and rejects invalid payloads", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    expect((await PUT(ctx({ name: "playerHome", enabled: true }, "PUT"))).status).toBe(401);

    mockGetSession.mockResolvedValue({ user: { id: "u-lab" } } as never);
    expect((await PUT(ctx("{nope", "PUT"))).status).toBe(400);
    expect((await PUT(ctx({ name: "other", enabled: true }, "PUT"))).status).toBe(400);
    expect((await PUT(ctx({ name: "playerHome", enabled: "yes" }, "PUT"))).status).toBe(400);
  });

  it("enables the flag for that user only, including via the runtime endpoint", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "u-lab" } } as never);
    const response = await PUT(ctx({ name: "playerHome", enabled: true }, "PUT"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      flag: { name: "playerHome", enabled: true, userEnabled: true, globalEnabled: false },
    });

    await expect((await getPublicFeatureFlags(ctx(undefined, "GET", "cookie=1"))).json())
      .resolves.toEqual({ flags: { playerHome: true, multiGroupJourney: false } });
    await expect((await getPublicFeatureFlags(ctx(undefined, "GET"))).json())
      .resolves.toEqual({ flags: { playerHome: false, multiGroupJourney: false } });
  });

  it("keeps the flag on for everyone when the admin enables it", async () => {
    await prisma.featureFlag.create({ data: { name: "playerHome", enabled: true, updatedBy: "admin-1" } });
    mockGetSession.mockResolvedValue({ user: { id: "u-lab" } } as never);

    const response = await PUT(ctx({ name: "playerHome", enabled: false }, "PUT"));
    await expect(response.json()).resolves.toEqual({
      flag: { name: "playerHome", enabled: true, userEnabled: false, globalEnabled: true },
    });
  });
});
