import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { getSession } from "~/lib/auth.helpers.server";
import { GET, PUT } from "~/pages/api/admin/feature-flags";
import { GET as getPublicFeatureFlags } from "~/pages/api/feature-flags";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthHelpersServer>();
  return { ...actual, getSession: vi.fn() };
});

const mockGetSession = vi.mocked(getSession);

function ctx(body?: unknown, method = "GET") {
  const request = new Request("http://localhost/api/admin/feature-flags", {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  return { request } as never;
}

async function seedUser(id: string, email: string) {
  await prisma.user.create({
    data: { id, name: id, email, emailVerified: true },
  });
}

beforeEach(async () => {
  await prisma.featureFlag.deleteMany();
  await prisma.session.deleteMany();
  await prisma.user.deleteMany();
  resetApiRateLimitStore();
  vi.clearAllMocks();
  process.env.ADMIN_EMAIL = "admin@test.com";
});

afterEach(() => {
  delete process.env.ADMIN_EMAIL;
});

describe("GET /api/admin/feature-flags", () => {
  it("returns 403 for signed-out and non-admin callers", async () => {
    mockGetSession.mockResolvedValueOnce(null);
    expect((await GET(ctx())).status).toBe(403);

    await seedUser("user-1", "player@test.com");
    mockGetSession.mockResolvedValueOnce({ user: { id: "user-1" } } as never);
    expect((await GET(ctx())).status).toBe(403);
  });

  it("lists known flags for the instance admin without caching", async () => {
    await seedUser("admin-1", "admin@test.com");
    mockGetSession.mockResolvedValue({ user: { id: "admin-1" } } as never);
    const response = await GET(ctx());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      flags: [
        { name: "playerHome", enabled: false, updatedAt: null, updatedBy: null },
        { name: "multiGroupJourney", enabled: false, updatedAt: null, updatedBy: null },
      ],
    });
  });
});

describe("PUT /api/admin/feature-flags", () => {
  beforeEach(async () => {
    await seedUser("admin-1", "admin@test.com");
  });

  it("returns 403 for non-admin callers", async () => {
    await seedUser("user-1", "player@test.com");
    mockGetSession.mockResolvedValue({ user: { id: "user-1" } } as never);
    const response = await PUT(ctx({ name: "playerHome", enabled: true }, "PUT"));
    expect(response.status).toBe(403);
  });

  it("rejects invalid payloads", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "admin-1" } } as never);
    expect((await PUT(ctx("{nope", "PUT"))).status).toBe(400);
    expect((await PUT(ctx({ name: "other", enabled: true }, "PUT"))).status).toBe(400);
    expect((await PUT(ctx({ name: "playerHome", enabled: "yes" }, "PUT"))).status).toBe(400);
  });

  it("toggles the flag for everyone and can roll it back", async () => {
    mockGetSession.mockResolvedValue({ user: { id: "admin-1" } } as never);

    const enabled = await PUT(ctx({ name: "playerHome", enabled: true }, "PUT"));
    expect(enabled.status).toBe(200);
    await expect(enabled.json()).resolves.toMatchObject({
      flag: { name: "playerHome", enabled: true, updatedBy: "admin-1" },
    });
    await expect((await getPublicFeatureFlags({} as never)).json()).resolves.toEqual({ flags: { playerHome: true, multiGroupJourney: false } });

    const disabled = await PUT(ctx({ name: "playerHome", enabled: false }, "PUT"));
    expect(disabled.status).toBe(200);
    await expect((await getPublicFeatureFlags({} as never)).json()).resolves.toEqual({ flags: { playerHome: false, multiGroupJourney: false } });
  });
});
