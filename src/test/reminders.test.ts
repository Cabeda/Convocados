import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { getUpcomingReminders, getPostGameReminders, markReminderSent } from "~/lib/reminders.server";
import { syncOccurrenceTime } from "~/lib/advanceOccurrence.server";

// Seed helpers
async function seedUser(id = "user-rem-1") {
  await prisma.user.upsert({
    where: { id },
    update: {},
    create: { id, name: "Reminder User", email: `${id}@test.com`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
  });
  return id;
}

async function seedEvent(ownerId: string, dateTime: Date, id = "evt-rem-1") {
  await prisma.event.upsert({
    where: { id },
    update: { dateTime },
    create: {
      id, title: "Reminder Game", location: "Test Field", dateTime,
      maxPlayers: 10, ownerId, createdAt: new Date(), updatedAt: new Date(),
    },
  });
  return id;
}

/** Point the Event at a Game with the given status — the reminder guard's only input. */
async function seedCurrentGame(eventId: string, status: string, dateTime: Date) {
  const game = await prisma.game.create({ data: { eventId, dateTime, status } });
  await prisma.event.update({ where: { id: eventId }, data: { currentGameId: game.id } });
  return game.id;
}

beforeEach(async () => {
  await prisma.scheduledJob.deleteMany();
  await prisma.reminderLog.deleteMany();
  await prisma.player.deleteMany();
  await prisma.event.deleteMany();
  await prisma.session.deleteMany();
  await prisma.account.deleteMany();
  await prisma.user.deleteMany();
});

describe("getUpcomingReminders", () => {
  it("returns events needing 24h reminder", async () => {
    const userId = await seedUser();
    const inAbout24h = new Date(Date.now() + 23.5 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, inAbout24h);
    await prisma.player.create({ data: { name: "Player1", eventId, userId } });

    const reminders = await getUpcomingReminders("24h");
    expect(reminders.length).toBeGreaterThanOrEqual(1);
    expect(reminders.some((r) => r.eventId === eventId)).toBe(true);
  });

  it("skips events already reminded", async () => {
    const userId = await seedUser();
    const inAbout24h = new Date(Date.now() + 23.5 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, inAbout24h);
    await prisma.player.create({ data: { name: "Player1", eventId, userId } });
    await markReminderSent(eventId, "24h");

    const reminders = await getUpcomingReminders("24h");
    expect(reminders.every((r) => r.eventId !== eventId)).toBe(true);
  });

  it("returns events needing 2h reminder", async () => {
    const userId = await seedUser();
    const inAbout2h = new Date(Date.now() + 1.5 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, inAbout2h, "evt-rem-2h");
    await prisma.player.create({ data: { name: "Player1", eventId, userId } });

    const reminders = await getUpcomingReminders("2h");
    expect(reminders.some((r) => r.eventId === eventId)).toBe(true);
  });

  it("ignores past events", async () => {
    const userId = await seedUser();
    const past = new Date(Date.now() - 60 * 60 * 1000);
    await seedEvent(userId, past, "evt-past");

    const reminders = await getUpcomingReminders("24h");
    expect(reminders.every((r) => r.eventId !== "evt-past")).toBe(true);
  });

  // #2223: a one-off cancel leaves Event.dateTime in the window the cron scans,
  // so the current Game's status is what says the occurrence will not happen.
  it("excludes an event whose current game was cancelled", async () => {
    const userId = await seedUser();
    const inAbout24h = new Date(Date.now() + 23.5 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, inAbout24h, "evt-cancelled-24h");
    await seedCurrentGame(eventId, "cancelled", inAbout24h);

    const reminders = await getUpcomingReminders("24h");
    expect(reminders.every((r) => r.eventId !== eventId)).toBe(true);
  });

  it("keeps an event whose current game is still upcoming", async () => {
    const userId = await seedUser();
    const inAbout24h = new Date(Date.now() + 23.5 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, inAbout24h, "evt-upcoming-24h");
    await seedCurrentGame(eventId, "upcoming", inAbout24h);

    const reminders = await getUpcomingReminders("24h");
    expect(reminders.some((r) => r.eventId === eventId)).toBe(true);
  });
});

describe("markReminderSent", () => {
  it("creates a reminder log entry", async () => {
    const userId = await seedUser();
    const eventId = await seedEvent(userId, new Date(Date.now() + 24 * 60 * 60 * 1000));

    await markReminderSent(eventId, "24h");

    const log = await prisma.reminderLog.findFirst({ where: { eventId, type: "24h" } });
    expect(log).not.toBeNull();
  });
});

describe("getPostGameReminders", () => {
  it("returns events where the game has ended", async () => {
    const userId = await seedUser();
    // Game started 2h ago with 60min duration → ended 1h ago
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, twoHoursAgo, "evt-post-game");
    await prisma.player.create({ data: { name: "Player1", eventId, userId } });

    const reminders = await getPostGameReminders();
    expect(reminders.some((r) => r.eventId === eventId)).toBe(true);
  });

  it("does not return future events", async () => {
    const userId = await seedUser();
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await seedEvent(userId, future, "evt-future");

    const reminders = await getPostGameReminders();
    expect(reminders.every((r) => r.eventId !== "evt-future")).toBe(true);
  });

  it("does not return events where game is still in progress", async () => {
    const userId = await seedUser();
    // Game started 30min ago with 60min duration → still in progress
    const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000);
    await seedEvent(userId, thirtyMinAgo, "evt-in-progress");

    const reminders = await getPostGameReminders();
    expect(reminders.every((r) => r.eventId !== "evt-in-progress")).toBe(true);
  });

  it("does not return events where post-game reminder was already sent", async () => {
    const userId = await seedUser();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, twoHoursAgo, "evt-already-sent");
    await markReminderSent(eventId, "post-game");

    const reminders = await getPostGameReminders();
    expect(reminders.every((r) => r.eventId !== eventId)).toBe(true);
  });

  // #2223: the add-your-score push must not chase a group whose game was cancelled.
  it("excludes an event whose current game was cancelled", async () => {
    const userId = await seedUser();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, twoHoursAgo, "evt-cancelled-post");
    await seedCurrentGame(eventId, "cancelled", twoHoursAgo);

    const reminders = await getPostGameReminders();
    expect(reminders.every((r) => r.eventId !== eventId)).toBe(true);
  });

  it("still asks for the score of a game that was played", async () => {
    const userId = await seedUser();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, twoHoursAgo, "evt-played-post");
    await seedCurrentGame(eventId, "played", twoHoursAgo);

    const reminders = await getPostGameReminders();
    expect(reminders.some((r) => r.eventId === eventId)).toBe(true);
  });

  it("does not return events older than 4 hours", async () => {
    const userId = await seedUser();
    const fiveHoursAgo = new Date(Date.now() - 5 * 60 * 60 * 1000);
    await seedEvent(userId, fiveHoursAgo, "evt-old");

    const reminders = await getPostGameReminders();
    expect(reminders.every((r) => r.eventId !== "evt-old")).toBe(true);
  });

  it("includes player data in the reminder", async () => {
    const userId = await seedUser();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, twoHoursAgo, "evt-with-players");
    await prisma.player.create({ data: { name: "Alice", eventId, userId } });
    await prisma.player.create({ data: { name: "Bob", eventId, order: 1 } });

    const reminders = await getPostGameReminders();
    const reminder = reminders.find((r) => r.eventId === eventId);
    expect(reminder).toBeDefined();
    expect(reminder!.players).toHaveLength(2);
    expect(reminder!.players.map((p) => p.name)).toContain("Alice");
    expect(reminder!.players.map((p) => p.name)).toContain("Bob");
  });
});

// #2223: an organizer who re-times an Event whose occurrence was cancelled must
// not re-arm the reminder chain for a game nobody will play.
describe("syncOccurrenceTime reminder arming", () => {
  it("arms no reminder job when the current Game is cancelled", async () => {
    const userId = await seedUser();
    const kickoff = new Date(Date.now() + 3 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, kickoff, "evt-sync-cancelled");
    await seedCurrentGame(eventId, "cancelled", kickoff);
    const before = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });

    const moved = new Date(kickoff.getTime() + 60 * 60 * 1000);
    await prisma.event.update({ where: { id: eventId }, data: { dateTime: moved } });
    await syncOccurrenceTime(before, { dateTime: moved });

    const jobs = await prisma.scheduledJob.findMany({
      where: { eventId, type: { in: ["reminder_24h", "reminder_2h", "reminder_1h", "post_game"] } },
      select: { type: true },
    });
    expect(jobs).toEqual([]);
  });

  it("still arms the reminder chain when the current Game is live", async () => {
    const userId = await seedUser();
    const kickoff = new Date(Date.now() + 30 * 60 * 60 * 1000);
    const eventId = await seedEvent(userId, kickoff, "evt-sync-live");
    await seedCurrentGame(eventId, "upcoming", kickoff);
    const before = await prisma.event.findUniqueOrThrow({ where: { id: eventId } });

    const moved = new Date(kickoff.getTime() + 60 * 60 * 1000);
    await prisma.event.update({ where: { id: eventId }, data: { dateTime: moved } });
    await syncOccurrenceTime(before, { dateTime: moved });

    const jobs = await prisma.scheduledJob.findMany({
      where: { eventId, type: { in: ["reminder_24h", "reminder_2h", "reminder_1h", "post_game"] } },
      select: { type: true },
    });
    expect(jobs.map((j) => j.type).sort()).toEqual(["post_game", "reminder_1h", "reminder_24h", "reminder_2h"]);
  });
});
