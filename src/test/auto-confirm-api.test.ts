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
});

function ctx(eventId: string, body: unknown) {
  return {
    request: new Request(`http://localhost/api/events/${eventId}/auto-confirm`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: { id: eventId },
    url: new URL(`http://localhost/api/events/${eventId}/auto-confirm`),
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
  it("enables auto-confirm for the event owner and returns the stored pair", async () => {
    const event = await seedEvent();
    asOwner();

    const res = await PUT(ctx(event.id, { autoConfirmEnabled: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ autoConfirmEnabled: true, autoConfirmThreshold: 3 });

    const updated = await prisma.event.findUnique({ where: { id: event.id } });
    expect(updated!.autoConfirmEnabled).toBe(true);
  });

  it("stores a threshold inside the 2-5 range", async () => {
    const event = await seedEvent();
    asOwner();

    const res = await PUT(ctx(event.id, { autoConfirmThreshold: 5 }));
    expect(res.status).toBe(200);
    expect((await res.json()).autoConfirmThreshold).toBe(5);
  });

  it("rejects a threshold outside 2-5 or not an integer", async () => {
    const event = await seedEvent();
    asOwner();

    for (const autoConfirmThreshold of [1, 6, 2.5, "3"]) {
      const res = await PUT(ctx(event.id, { autoConfirmThreshold }));
      expect(res.status, `threshold=${autoConfirmThreshold}`).toBe(400);
    }
  });

  it("rejects a non-boolean enabled flag", async () => {
    const event = await seedEvent();
    asOwner();

    const res = await PUT(ctx(event.id, { autoConfirmEnabled: "yes" }));
    expect(res.status).toBe(400);
  });

  it("rejects an empty update", async () => {
    const event = await seedEvent();
    asOwner();

    const res = await PUT(ctx(event.id, {}));
    expect(res.status).toBe(400);
  });

  it("returns 404 for a missing event", async () => {
    asOwner();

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
