import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { buildAccessCookie, hashPassword } from "~/lib/eventAccess";

import { GET as getKnownPlayers } from "~/pages/api/events/[id]/known-players";
import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { GET as getGuestRsvps } from "~/pages/api/events/[id]/rsvp/guests";

/**
 * ADR 0034: an unlocked Event keeps its anonymous read (the link is the
 * capability), but a password-locked Event answers read-only sub-resources with
 * the same gate as its page. Account-linked identities in `known-players`
 * (userId, image, follower identity) are narrower still: only the owner, an
 * event admin or an invitee may see them.
 */

vi.mock("~/lib/auth.helpers.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/auth.helpers.server")>();
  return { ...actual, getSession: vi.fn() };
});

import { getSession } from "~/lib/auth.helpers.server";
const mockGetSession = vi.mocked(getSession);

let ownerId = "";
let otherUserId = "";

function ctx(eventId: string, path: string, opts: { cookie?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  const request = new Request(`http://localhost/api/events/${eventId}/${path}`, { headers });
  return { params: { id: eventId }, request, url: new URL(request.url) } as any;
}

async function seedEvent(opts: { ownerId?: string | null; accessPassword?: string | null } = {}) {
  return prisma.event.create({
    data: {
      title: "Locked Reads",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
      teamOneName: "Ninjas",
      teamTwoName: "Gunas",
      ownerId: opts.ownerId ?? null,
      accessPassword: opts.accessPassword ?? null,
    },
  });
}

function signIn(userId: string) {
  mockGetSession.mockResolvedValue({ user: { id: userId, name: userId } } as any);
}

beforeEach(async () => {
  await resetApiRateLimitStore();
  await prisma.rsvp.deleteMany();
  await prisma.eventInvite.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.eventFollow.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.game.deleteMany();
  await prisma.player.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  mockGetSession.mockResolvedValue(null);

  await prisma.user.create({ data: { id: "owner", name: "Owner", email: "owner@test.com", emailVerified: true } });
  await prisma.user.create({ data: { id: "other", name: "Other", email: "other@test.com", emailVerified: true } });
  ownerId = "owner";
  otherUserId = "other";
});

describe("locked Event read sub-resources", () => {
  const routes = [
    { name: "known-players", path: "known-players", handler: getKnownPlayers },
    { name: "attendance", path: "attendance", handler: getAttendance },
    { name: "rsvp/guests", path: "rsvp/guests", handler: getGuestRsvps },
  ] as const;

  for (const route of routes) {
    it(`${route.name} refuses an anonymous caller on a locked Event`, async () => {
      const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });

      const res = await route.handler(ctx(event.id, route.path));

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ locked: true, reason: "password_required" });
    });

    it(`${route.name} keeps its anonymous read on an unlocked Event`, async () => {
      const event = await seedEvent({ ownerId });

      const res = await route.handler(ctx(event.id, route.path));

      expect(res.status).toBe(200);
    });

    it(`${route.name} admits the owner, an admin, an invitee and an access-cookie holder`, async () => {
      const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });

      signIn(ownerId);
      expect((await route.handler(ctx(event.id, route.path))).status).toBe(200);

      await prisma.eventAdmin.create({ data: { eventId: event.id, userId: otherUserId } });
      signIn(otherUserId);
      expect((await route.handler(ctx(event.id, route.path))).status).toBe(200);

      await prisma.eventAdmin.deleteMany({ where: { eventId: event.id } });
      await prisma.eventInvite.create({ data: { eventId: event.id, userId: otherUserId } });
      expect((await route.handler(ctx(event.id, route.path))).status).toBe(200);

      mockGetSession.mockResolvedValue(null);
      const cookie = buildAccessCookie(null, event.id, event.accessPassword!);
      expect((await route.handler(ctx(event.id, route.path, { cookie }))).status).toBe(200);
    });
  }

  it("known-players hides account userIds and images from an anonymous caller on an unlocked Event", async () => {
    const event = await seedEvent({ ownerId });
    await prisma.user.create({
      data: { id: "linked", name: "Linked", email: "linked@test.com", emailVerified: true, image: "https://example.com/linked.jpg" },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Linked", userId: "linked", gamesPlayed: 3 } });
    await prisma.eventFollow.create({ data: { eventId: event.id, userId: "linked" } });

    const res = await getKnownPlayers(ctx(event.id, "known-players"));
    const body = await res.json();

    expect(res.status).toBe(200);
    const linked = body.players.find((p: { name: string }) => p.name === "Linked");
    expect(linked).toMatchObject({ name: "Linked", userId: null, image: null });
  });

  it("known-players returns account userIds and images to the owner and an invitee", async () => {
    const event = await seedEvent({ ownerId, accessPassword: hashPassword("secret") });
    await prisma.user.create({
      data: { id: "linked", name: "Linked", email: "linked@test.com", emailVerified: true, image: "https://example.com/linked.jpg" },
    });
    await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Linked", userId: "linked", gamesPlayed: 3 } });

    signIn(ownerId);
    const ownerBody = await (await getKnownPlayers(ctx(event.id, "known-players"))).json();
    expect(ownerBody.players.find((p: { name: string }) => p.name === "Linked")).toMatchObject({
      userId: "linked",
      image: "https://example.com/linked.jpg",
    });

    await prisma.eventInvite.create({ data: { eventId: event.id, userId: otherUserId } });
    signIn(otherUserId);
    const inviteeBody = await (await getKnownPlayers(ctx(event.id, "known-players"))).json();
    expect(inviteeBody.players.find((p: { name: string }) => p.name === "Linked")).toMatchObject({ userId: "linked" });
  });
});
