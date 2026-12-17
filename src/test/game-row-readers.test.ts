import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "~/lib/db.server";

vi.mock("~/lib/logger.server", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("~/lib/auth.helpers.server", () => ({
  getSession: vi.fn().mockResolvedValue(null),
  checkEventAdmin: vi.fn().mockResolvedValue(false),
  checkOwnership: vi.fn(),
}));

import { GET as getAttendance } from "~/pages/api/events/[id]/attendance";
import { GET as getPriority } from "~/pages/api/events/[id]/priority/index";
import { autoPriorityEnroll } from "~/lib/priority.server";

function ctx(eventId: string) {
  const url = `http://localhost/api/events/${eventId}/attendance`;
  return { params: { id: eventId }, request: new Request(url), url: new URL(url) } as any;
}

function snapshot(names: string[]): string {
  return JSON.stringify([{ team: "A", players: names.map((name, order) => ({ name, order })) }]);
}

async function seedEvent(overrides: Record<string, unknown> = {}) {
  return prisma.event.create({
    data: {
      title: "Game rows",
      location: "Pitch",
      dateTime: new Date(Date.now() + 86_400_000),
      maxPlayers: 10,
      ...overrides,
    },
  });
}

async function seedGame(eventId: string, dateTime: Date, status = "played") {
  return prisma.game.create({
    data: { eventId, dateTime, status, teamOneName: "A", teamTwoName: "B" },
  });
}

async function addParticipant(
  gameId: string,
  eventId: string,
  name: string,
  order: number,
  team: string | null = null,
  status = "active",
  archivedAt: Date | null = null,
) {
  const eventPlayer = await prisma.eventPlayer.upsert({
    where: { eventId_name: { eventId, name } },
    create: { eventId, name },
    update: {},
  });
  return prisma.gameParticipant.create({
    data: { gameId, eventPlayerId: eventPlayer.id, order, team, status, archivedAt },
  });
}

async function seedHistory(
  eventId: string,
  dateTime: Date,
  teamsSnapshot: string | null = null,
) {
  return prisma.gameHistory.create({
    data: {
      eventId,
      dateTime,
      status: "played",
      teamOneName: "A",
      teamTwoName: "B",
      teamsSnapshot,
    },
  });
}

async function seedPoisonedHistory(eventId: string, dateTime: Date, ghost: string) {
  return seedHistory(eventId, dateTime, snapshot([ghost]));
}

async function enroll(eventId: string, name: string) {
  const id = `u-${name.replace(/\s+/g, "-").toLowerCase()}`;
  const user = await prisma.user.create({
    data: { id, name, email: `${id}@test.com`, emailVerified: true },
  });
  await prisma.priorityEnrollment.create({
    data: { eventId, userId: user.id, source: "auto", optedIn: true },
  });
  return user;
}

const prioritySettings = {
  priorityEnabled: true,
  priorityThreshold: 1,
  priorityWindow: 1,
  priorityMinGames: 1,
  priorityMaxPercent: 100,
  priorityDeadlineHours: 24,
};

beforeEach(async () => {
  await prisma.priorityConfirmation.deleteMany();
  await prisma.priorityEnrollment.deleteMany();
  await prisma.gameParticipant.deleteMany();
  await prisma.game.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.gameHistory.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("Game-row readers", () => {
  it("attendance and priority report the durable Game roster over a disagreeing snapshot", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await addParticipant(game.id, event.id, "Real Rita", 0, "A");
    await seedPoisonedHistory(event.id, at, "Ghost Gary");
    await enroll(event.id, "Real Rita");
    await enroll(event.id, "Ghost Gary");

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.map((p: { name: string }) => p.name)).toEqual(["Real Rita"]);

    const priority = await (await getPriority(ctx(event.id))).json();
    expect(priority.eligible.map((e: { name: string }) => e.name)).toEqual(["Real Rita"]);
  });

  it("an empty Game roster plays nobody even when a snapshot names a ghost", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    await seedGame(event.id, at);
    await seedPoisonedHistory(event.id, at, "Ghost Gary");
    await enroll(event.id, "Ghost Gary");

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(0);
    expect(attendance.players).toEqual([]);

    const priority = await (await getPriority(ctx(event.id))).json();
    expect(priority.eligible).toEqual([]);
    expect(priority.ineligible[0].reason).toContain("needs 1 games (played 0)");
  });

  it("autoPriorityEnroll reads the Game roster, not the frozen snapshot", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await addParticipant(game.id, event.id, "Real Rita", 0, "A");
    await seedPoisonedHistory(event.id, at, "Ghost Gary");
    const rita = await enroll(event.id, "Real Rita");

    await autoPriorityEnroll(event.id);

    const confirmations = await prisma.priorityConfirmation.findMany({
      where: { eventId: event.id },
    });
    expect(confirmations.map((c) => c.userId)).toEqual([rita.id]);
  });

  it("counts only drawn active participants of played Games", async () => {
    const event = await seedEvent();
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await seedHistory(event.id, at);
    await addParticipant(game.id, event.id, "Drawn Dana", 0, "A");
    await addParticipant(game.id, event.id, "Bench Bea", 1, null);
    await addParticipant(game.id, event.id, "Pending Pat", 2, "B", "pending");
    await addParticipant(game.id, event.id, "Archived Ana", 3, "B", "active", new Date());
    const cancelled = await seedGame(event.id, new Date(at.getTime() + 86_400_000), "cancelled");
    await addParticipant(cancelled.id, event.id, "Cancelled Cat", 0, "A");

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.map((p: { name: string }) => p.name)).toEqual(["Drawn Dana"]);
  });

  it("counts the whole active roll when no side was drawn", async () => {
    const event = await seedEvent();
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await seedHistory(event.id, at);
    await addParticipant(game.id, event.id, "Ana", 0);
    await addParticipant(game.id, event.id, "Bruno", 1);

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bruno"]);
  });

  it("excludes bench players from a never-drawn roll using the frozen lineup", async () => {
    const event = await seedEvent();
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await seedHistory(event.id, at, snapshot(["Ana", "Bruno"]));
    await addParticipant(game.id, event.id, "Ana", 0);
    await addParticipant(game.id, event.id, "Bruno", 1);
    await addParticipant(game.id, event.id, "Bench Ben", 2);

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.map((p: { name: string }) => p.name)).toEqual(["Ana", "Bruno"]);
  });

  it("keeps a pre-backfill GameHistory-only occurrence via its frozen snapshot", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    await seedHistory(event.id, at, snapshot(["Legacy Lena"]));
    await enroll(event.id, "Legacy Lena");

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(1);
    expect(attendance.players.map((p: { name: string }) => p.name)).toEqual(["Legacy Lena"]);

    const priority = await (await getPriority(ctx(event.id))).json();
    expect(priority.eligible.map((e: { name: string }) => e.name)).toEqual(["Legacy Lena"]);
  });

  it("autoPriorityEnroll excludes bench players from a never-drawn roll", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await seedHistory(event.id, at, snapshot(["Ana", "Bruno"]));
    await addParticipant(game.id, event.id, "Ana", 0);
    await addParticipant(game.id, event.id, "Bruno", 1);
    await addParticipant(game.id, event.id, "Bench Ben", 2);
    const ana = await enroll(event.id, "Ana");
    const bruno = await enroll(event.id, "Bruno");
    const bench = await enroll(event.id, "Bench Ben");

    await autoPriorityEnroll(event.id);

    const confirmations = await prisma.priorityConfirmation.findMany({
      where: { eventId: event.id },
    });
    expect(confirmations.map((c) => c.userId).sort()).toEqual([ana.id, bruno.id].sort());
    expect(confirmations.map((c) => c.userId)).not.toContain(bench.id);
  });

  it("autoPriorityEnroll confirms a pre-backfill GameHistory-only player", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    await seedHistory(event.id, at, snapshot(["Legacy Lena"]));
    const lena = await enroll(event.id, "Legacy Lena");

    await autoPriorityEnroll(event.id);

    const confirmations = await prisma.priorityConfirmation.findMany({
      where: { eventId: event.id },
    });
    expect(confirmations.map((c) => c.userId)).toEqual([lena.id]);
  });

  it("ignores an unscored ended Game that has no recorded occurrence", async () => {
    const event = await seedEvent(prioritySettings);
    const at = new Date(Date.now() - 86_400_000);
    const game = await seedGame(event.id, at);
    await addParticipant(game.id, event.id, "Ana", 0);
    await addParticipant(game.id, event.id, "Bruno", 1);
    await enroll(event.id, "Ana");

    const attendance = await (await getAttendance(ctx(event.id))).json();
    expect(attendance.totalGames).toBe(0);
    expect(attendance.players).toEqual([]);

    const priority = await (await getPriority(ctx(event.id))).json();
    expect(priority.eligible).toEqual([]);
    expect(priority.ineligible[0].reason).toContain("needs 1 games (played 0)");
  });
});
