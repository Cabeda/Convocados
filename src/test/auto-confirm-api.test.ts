import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { PUT } from "~/pages/api/events/[id]/auto-confirm";
import { checkOwnership } from "~/lib/auth.helpers.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return { ...actual, checkOwnership: vi.fn() };
});

beforeEach(async () => {
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
  vi.mocked(checkOwnership).mockResolvedValue({ isOwner: true, isAdmin: false, session: null } as any);
});

function ctx(eventId: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/auto-confirm`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id: eventId },
  } as any;
}

async function seedEvent(id = "evt-auto-1") {
  const user = await prisma.user.create({
    data: { id: `${id}-owner`, name: "Owner", email: `${id}@test.com`, emailVerified: true },
  });
  const event = await prisma.event.create({
    data: { id, title: "Auto Game", location: "Pitch", dateTime: new Date(), maxPlayers: 10, ownerId: user.id, isRecurring: true },
  });
  return event;
}

function asOwner(isOwner = true, isAdmin = false) {
  vi.mocked(checkOwnership).mockResolvedValue({ isOwner, isAdmin, session: null } as any);
}

describe("PUT /api/events/[id]/auto-confirm", () => {
  it("stores enabled and threshold for the event owner", async () => {
    const event = await seedEvent();
    const enabled = await PUT(ctx(event.id, { autoConfirmEnabled: true }));
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ autoConfirmEnabled: true, autoConfirmThreshold: 3 });
    expect((await prisma.event.findUnique({ where: { id: event.id } }))!.autoConfirmEnabled).toBe(true);

    const threshold = await PUT(ctx(event.id, { autoConfirmThreshold: 5 }));
    expect(threshold.status).toBe(200);
    expect((await threshold.json()).autoConfirmThreshold).toBe(5);
  });

  it("rejects an invalid threshold, flag, or empty update", async () => {
    const event = await seedEvent();
    for (const body of [
      { autoConfirmThreshold: 1 }, { autoConfirmThreshold: 6 }, { autoConfirmThreshold: 2.5 },
      { autoConfirmThreshold: "3" }, { autoConfirmEnabled: "yes" }, {},
    ]) {
      const res = await PUT(ctx(event.id, body));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("returns 404 for a missing event", async () => {
    const res = await PUT(ctx("missing-event", { autoConfirmEnabled: true }));
    expect(res.status).toBe(404);
  });

  it("returns 403 for a non-owner non-admin, and lets an event admin through", async () => {
    const event = await seedEvent();
    asOwner(false, false);
    expect((await PUT(ctx(event.id, { autoConfirmEnabled: true }))).status).toBe(403);

    asOwner(false, true);
    expect((await PUT(ctx(event.id, { autoConfirmEnabled: true }))).status).toBe(200);
  });
});
