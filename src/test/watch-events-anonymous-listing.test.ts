/**
 * #1777 — GET /api/watch/events must not be an anonymous enumeration surface.
 *
 * The listing is only for discoverable Events: no unlisted Event, no
 * password-locked Event, and no roster or score for a caller with no session.
 * A password-locked Event fetched by id answers 403 `locked` like the sibling
 * `GET /api/events/{id}`, while an owner still receives the score.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";
import { hashPassword } from "~/lib/eventAccess";
import { discoverableUpcomingWhere } from "~/lib/discoverableEvents.server";

const mockGetSession = vi.fn().mockResolvedValue(null);
const mockCheckEventAdmin = vi.fn().mockResolvedValue(false);

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: (...args: any[]) => mockGetSession(...args),
  checkOwnership: vi.fn().mockResolvedValue({ isOwner: false, isAdmin: false, session: null }),
  checkEventAdmin: (...args: any[]) => mockCheckEventAdmin(...args),
}));
vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { GET } from "~/pages/api/watch/events";

const FIXED_NOON = new Date(2026, 5, 15, 12, 0, 0, 0);

function todayAt(hour: number) {
  return new Date(2026, 5, 15, hour, 0, 0, 0);
}

function ctx(path = "/api/watch/events") {
  const request = new Request(`http://localhost${path}`, { method: "GET" });
  return { request, params: {} } as any;
}

async function seedEvent(opts: {
  title: string;
  hour: number;
  isPublic?: boolean;
  password?: string;
  memberName?: string;
  score?: [number, number];
  ownerId?: string | null;
}) {
  const event = await prisma.event.create({
    data: {
      title: opts.title,
      location: "Pitch",
      dateTime: todayAt(opts.hour),
      isPublic: opts.isPublic ?? true,
      ownerId: opts.ownerId ?? null,
      accessPassword: opts.password ? hashPassword(opts.password) : null,
    },
  });

  if (opts.memberName) {
    for (const name of ["Team A", "Team B"]) {
      const team = await prisma.teamResult.create({ data: { name, eventId: event.id } });
      await prisma.teamMember.create({
        data: { name: opts.memberName, order: 0, teamResultId: team.id },
      });
    }
  }

  if (opts.score) {
    await prisma.gameHistory.create({
      data: {
        eventId: event.id,
        dateTime: todayAt(opts.hour),
        teamOneName: "Team A",
        teamTwoName: "Team B",
        scoreOne: opts.score[0],
        scoreTwo: opts.score[1],
      },
    });
  }

  return event;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOON);

  await resetRateLimitStore();
  await resetApiRateLimitStore();
  await prisma.gameHistory.deleteMany();
  await prisma.teamMember.deleteMany();
  await prisma.teamResult.deleteMany();
  await prisma.eventInvite.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();

  mockGetSession.mockResolvedValue(null);
  mockCheckEventAdmin.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/watch/events anonymous access (#1777)", () => {
  it("lists only discoverable Events, without an unlisted or locked Event's roster or score", async () => {
    const open = await seedEvent({
      title: "Open Game",
      hour: 14,
      memberName: "Open Game Member",
      score: [3, 1],
    });
    const locked = await seedEvent({
      title: "Locked Game",
      hour: 15,
      password: "secret",
      memberName: "Locked Game Member",
      score: [2, 2],
    });
    const unlisted = await seedEvent({
      title: "Unlisted Game",
      hour: 16,
      isPublic: false,
      memberName: "Unlisted Game Member",
      score: [5, 4],
    });

    const res = await GET(ctx());
    expect(res.status).toBe(200);

    const body = await res.json();
    const ids = body.events.map((e: { id: string }) => e.id);
    expect(ids).toContain(open.id);
    expect(ids).not.toContain(locked.id);
    expect(ids).not.toContain(unlisted.id);

    const openRow = body.events.find((e: { id: string }) => e.id === open.id);
    expect(openRow.hasTeams).toBe(true);
    expect(openRow.latestGame).toBeNull();

    const raw = JSON.stringify(body);
    expect(raw).not.toContain("Open Game Member");
    expect(raw).not.toContain("Locked Game Member");
    expect(raw).not.toContain("Unlisted Game Member");
    expect(raw).not.toContain("scoreOne");
  });

  it("keeps an in-progress one-off game that the joinability helper would exclude", async () => {
    const inProgress = await seedEvent({
      title: "In Progress Game",
      hour: 11,
      memberName: "In Progress Member",
      score: [1, 0],
    });

    const joinable = await prisma.event.findMany({
      where: discoverableUpcomingWhere(FIXED_NOON),
      select: { id: true },
    });
    expect(joinable.map((e: { id: string }) => e.id)).not.toContain(inProgress.id);

    const res = await GET(ctx());
    expect(res.status).toBe(200);

    const body = await res.json();
    const row = body.events.find((e: { id: string }) => e.id === inProgress.id);
    expect(row).toBeDefined();
    expect(row.isHappeningNow).toBe(true);
    expect(row.latestGame).toBeNull();
    expect(JSON.stringify(body)).not.toContain("In Progress Member");
  });

  it("answers 403 locked for ?eventId= on a password-locked Event", async () => {
    const locked = await seedEvent({
      title: "Locked Game",
      hour: 15,
      password: "secret",
      memberName: "Locked Game Member",
      score: [2, 2],
    });

    const res = await GET(ctx(`/api/watch/events?eventId=${locked.id}`));
    expect(res.status).toBe(403);

    const body = await res.json();
    expect(body.locked).toBe(true);
    expect(body.id).toBe(locked.id);
    expect(body.hasPassword).toBe(true);
    expect(JSON.stringify(body)).not.toContain("Locked Game Member");
  });

  it("keeps the score for a signed-in player's own Event", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-1777", name: "Owner", email: "owner-1777@test.com", emailVerified: true },
    });
    const mine = await seedEvent({
      title: "My Game",
      hour: 14,
      memberName: "My Game Member",
      score: [4, 0],
      ownerId: owner.id,
    });
    await prisma.player.create({
      data: { name: "Owner Player", eventId: mine.id, userId: owner.id },
    });
    mockGetSession.mockResolvedValue({ user: { id: owner.id, name: "Owner" } });

    const res = await GET(ctx());
    expect(res.status).toBe(200);

    const body = await res.json();
    const ids = body.events.map((e: { id: string }) => e.id);
    expect(ids).toEqual([mine.id]);
    expect(body.events[0].latestGame).not.toBeNull();
    expect(body.events[0].latestGame.scoreOne).toBe(4);
  });

  it("still serves the score of a locked Event to its owner", async () => {
    const owner = await prisma.user.create({
      data: { id: "owner-locked", name: "Owner", email: "owner-locked@test.com", emailVerified: true },
    });
    const locked = await seedEvent({
      title: "Locked Game",
      hour: 15,
      password: "secret",
      score: [2, 2],
      ownerId: owner.id,
    });
    mockGetSession.mockResolvedValue({ user: { id: owner.id, name: "Owner" } });

    const res = await GET(ctx(`/api/watch/events?eventId=${locked.id}`));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.id).toBe(locked.id);
    expect(body.latestGame.scoreOne).toBe(2);
  });
});
