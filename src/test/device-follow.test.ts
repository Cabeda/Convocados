import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { GET, POST, PUT, DELETE } from "~/pages/api/events/[id]/follow";
import { getSession } from "~/lib/auth.helpers.server";
import { authenticateRequest } from "~/lib/authenticate.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { buildDeviceCookie, DEVICE_COOKIE, newDeviceId, parseDeviceCookie, signDeviceId } from "~/lib/deviceIdentity.server";

vi.mock("~/lib/auth.helpers.server", () => ({ getSession: vi.fn() }));
vi.mock("~/lib/authenticate.server", () => ({ authenticateRequest: vi.fn() }));

const mockGetSession = vi.mocked(getSession);
const mockAuthenticateRequest = vi.mocked(authenticateRequest);

beforeEach(async () => {
  await prisma.deviceEventFollow.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
  mockAuthenticateRequest.mockResolvedValue(null);
  mockGetSession.mockResolvedValue(null);
});

function ctx(id: string, method = "GET", cookie?: string) {
  return {
    request: new Request(`http://localhost/api/events/${id}/follow`, {
      method,
      headers: cookie ? { cookie } : undefined,
    }),
    params: { id },
  } as any;
}

async function seedEvent(id = "device-event") {
  await prisma.event.create({
    data: { id, title: "Device Follow", location: "Pitch", dateTime: new Date(), maxPlayers: 10 },
  });
  return id;
}

async function seedUser(id = "device-user") {
  return prisma.user.create({ data: { id, name: "Device User", email: `${id}@test.com`, emailVerified: true } });
}

const cookiePair = (res: Response) => res.headers.get("set-cookie")!.split(";")[0];

describe("device cookie", () => {
  it("round-trips a signed id and rejects missing, malformed or tampered values", () => {
    const id = newDeviceId();
    expect(signDeviceId(id)).toMatch(new RegExp(`^${id}\\.[a-f0-9]{64}$`));
    expect(parseDeviceCookie(buildDeviceCookie(id).split(";")[0])).toBe(id);
    expect(parseDeviceCookie(null)).toBeNull();
    expect(parseDeviceCookie("other=1")).toBeNull();
    expect(parseDeviceCookie(`${DEVICE_COOKIE}=not-a-device`)).toBeNull();
    expect(parseDeviceCookie(`${DEVICE_COOKIE}=${id}.${"0".repeat(10)}`)).toBeNull();
  });

  it("rejects another secret and marks production cookies Secure", () => {
    const id = newDeviceId();
    const secret = process.env.DEVICE_COOKIE_SECRET;
    const nodeEnv = process.env.NODE_ENV;
    process.env.DEVICE_COOKIE_SECRET = "secret-one";
    const value = buildDeviceCookie(id).split(";")[0];
    process.env.DEVICE_COOKIE_SECRET = "secret-two";
    expect(parseDeviceCookie(value)).toBeNull();
    process.env.NODE_ENV = "production";
    expect(buildDeviceCookie(id)).toContain("; Secure");
    process.env.NODE_ENV = "development";
    expect(buildDeviceCookie(id)).not.toContain("; Secure");
    if (secret === undefined) delete process.env.DEVICE_COOKIE_SECRET;
    else process.env.DEVICE_COOKIE_SECRET = secret;
    process.env.NODE_ENV = nodeEnv;
  });
});

describe("anonymous follow by device", () => {
  it("follows, stores the device id, sets a signed HttpOnly cookie and persists across GETs", async () => {
    const id = await seedEvent();

    const post = await POST(ctx(id, "POST"));
    expect(post.status).toBe(200);
    const setCookie = post.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${DEVICE_COOKIE}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const rows = await prisma.deviceEventFollow.findMany({ where: { eventId: id } });
    expect(rows).toHaveLength(1);

    const first = await GET(ctx(id, "GET", cookiePair(post)));
    expect(await first.json()).toEqual({ following: true });
    const reload = await GET(ctx(id, "GET", cookiePair(post)));
    expect(await reload.json()).toEqual({ following: true });
  });

  it("unfollows by device and leaves a cleared cookie unable to read the follow", async () => {
    const id = await seedEvent();
    const post = await POST(ctx(id, "POST"));
    const cookie = cookiePair(post);
    const deviceId = (await prisma.deviceEventFollow.findFirst({ where: { eventId: id } }))!.deviceId;

    const del = await DELETE(ctx(id, "DELETE", cookie));
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true, following: false });
    expect(await prisma.deviceEventFollow.findMany({ where: { eventId: id } })).toHaveLength(0);

    // A row from an old cookie is not visible once that cookie is gone.
    await prisma.deviceEventFollow.create({ data: { eventId: id, deviceId } });
    const cleared = await GET(ctx(id, "GET"));
    expect(await cleared.json()).toEqual({ following: false });
  });

  it("rejects notification overrides for a device: they stay user-scoped", async () => {
    const id = await seedEvent();
    const post = await POST(ctx(id, "POST"));
    const res = await PUT(ctx(id, "PUT", cookiePair(post)));
    expect(res.status).toBe(401);
  });
});

describe("device follow survives sign-in", () => {
  it("adopts a device follow into EventFollow and clears the device row on the first signed-in read", async () => {
    const id = await seedEvent();
    const post = await POST(ctx(id, "POST"));
    const cookie = cookiePair(post);
    const deviceId = (await prisma.deviceEventFollow.findFirst({ where: { eventId: id } }))!.deviceId;
    const user = await seedUser();
    mockGetSession.mockResolvedValue({ user: { id: user.id, name: user.name } } as any);

    const get = await GET(ctx(id, "GET", cookie));
    expect((await get.json()).following).toBe(true);
    expect(await prisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId: user.id } } })).not.toBeNull();
    expect(await prisma.deviceEventFollow.findMany({ where: { eventId: id, deviceId } })).toHaveLength(0);
  });
});

describe("signed-in follow stays user-scoped", () => {
  it("writes EventFollow, not DeviceEventFollow, and still unfollows normally", async () => {
    const user = await seedUser();
    mockGetSession.mockResolvedValue({ user: { id: user.id, name: user.name } } as any);
    const id = await seedEvent();

    const post = await POST(ctx(id, "POST"));
    expect(post.status).toBe(200);
    expect(post.headers.get("set-cookie")).toBeNull();
    expect(await prisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId: user.id } } })).not.toBeNull();
    expect(await prisma.deviceEventFollow.count()).toBe(0);

    const get = await GET(ctx(id, "GET"));
    expect((await get.json()).following).toBe(true);

    const del = await DELETE(ctx(id, "DELETE"));
    expect(del.status).toBe(200);
    expect(await prisma.eventFollow.findUnique({ where: { eventId_userId: { eventId: id, userId: user.id } } })).toBeNull();
    expect(await prisma.deviceEventFollow.count()).toBe(0);
  });
});
