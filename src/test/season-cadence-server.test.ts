import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { prisma } from "~/lib/db.server";
import { ensureCadenceSeasons, notifyUpcomingSeasons, runSeasonCadenceSweep } from "~/lib/seasonCadence.server";
import { CURRENT_RULE_VERSION } from "~/lib/leaderboard";

const NOW = new Date("2026-11-15T12:00:00Z");

async function seedEvent(cadence: string | null, competitive = true) {
  await prisma.user.upsert({
    where: { id: "owner-cadence" },
    update: {},
    create: { id: "owner-cadence", name: "Owner", email: "owner-cadence@example.test" },
  });
  return prisma.event.create({
    data: {
      title: "Cadence",
      location: "Pitch",
      dateTime: new Date("2026-01-01T00:00:00Z"),
      ownerId: "owner-cadence",
      seasonCadence: cadence,
      eloEnabled: competitive,
      balanced: competitive,
    },
  });
}

beforeEach(async () => {
  await prisma.notificationJob.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.eventAdmin.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.season.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.event.deleteMany({ where: { title: "Cadence" } });
  await prisma.user.deleteMany({ where: { id: "owner-cadence" } });
});

afterEach(async () => {
  await prisma.notificationJob.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.eventAdmin.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.season.deleteMany({ where: { event: { title: "Cadence" } } });
  await prisma.event.deleteMany({ where: { title: "Cadence" } });
});

describe("ensureCadenceSeasons", () => {
  it("does nothing without a cadence", async () => {
    const event = await seedEvent(null);
    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(0);
    expect(await prisma.season.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("does nothing when the event is not competitive (Seasons need Elo and balanced teams)", async () => {
    const event = await seedEvent("quarterly", false);
    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(0);
  });

  it("rolls the league into August during the June–July off-season", async () => {
    const event = await seedEvent("portuguese-league");
    await ensureCadenceSeasons(event.id, new Date("2027-06-20T12:00:00Z"));
    const names = (await prisma.season.findMany({
      where: { eventId: event.id },
      orderBy: { registrationOpensAt: "asc" },
    })).map((season) => season.name);
    expect(names).toEqual(["2027/28", "2028/29"]);
  });

  it("creates the current and next period as registration seasons", async () => {
    const event = await seedEvent("quarterly");
    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(2);

    const seasons = await prisma.season.findMany({
      where: { eventId: event.id },
      orderBy: { registrationOpensAt: "asc" },
    });
    expect(seasons.map((season) => season.name)).toEqual(["2026 Q4", "2027 Q1"]);
    expect(seasons.every((season) => season.status === "registration")).toBe(true);
    expect(seasons.every((season) => season.ruleVersion === CURRENT_RULE_VERSION)).toBe(true);
    expect(CURRENT_RULE_VERSION).toBe("season-v3");
    expect(seasons[0].registrationOpensAt.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(seasons[0].registrationClosesAt.toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });

  it("is idempotent", async () => {
    const event = await seedEvent("quarterly");
    await ensureCadenceSeasons(event.id, NOW);
    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(0);
    expect(await prisma.season.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("fills around an existing manual season instead of overlapping it", async () => {
    const event = await seedEvent("quarterly");
    await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Manual",
        registrationOpensAt: new Date("2026-10-15T00:00:00Z"),
        registrationClosesAt: new Date("2026-11-30T00:00:00Z"),
      },
    });

    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(1);
    const names = (await prisma.season.findMany({ where: { eventId: event.id } })).map((s) => s.name);
    expect(names).toContain("Manual");
    expect(names).toContain("2027 Q1");
    expect(names).not.toContain("2026 Q4");
  });

  it("does not bring back a period the organizer cancelled", async () => {
    const event = await seedEvent("quarterly");
    await prisma.season.create({
      data: {
        eventId: event.id,
        name: "Abandoned",
        status: "cancelled",
        registrationOpensAt: new Date("2026-10-01T00:00:00Z"),
        registrationClosesAt: new Date("2026-12-31T00:00:00Z"),
      },
    });

    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(1);
    expect(await ensureCadenceSeasons(event.id, NOW)).toBe(0);
    await notifyUpcomingSeasons(event.id, new Date("2026-12-28T12:00:00Z"));
    const names = (await prisma.season.findMany({ where: { eventId: event.id } })).map((s) => s.name);
    expect(names.sort()).toEqual(["2027 Q1", "Abandoned"]);
  });
});

describe("notifyUpcomingSeasons", () => {
  async function seedUpcoming(eventId: string, opensAt: string) {
    return prisma.season.create({
      data: {
        eventId,
        name: "Next",
        registrationOpensAt: new Date(opensAt),
        registrationClosesAt: new Date("2027-12-31T00:00:00Z"),
      },
    });
  }

  it("warns the owner and admins once, a week before the Season opens", async () => {
    const event = await seedEvent("quarterly");
    await prisma.user.upsert({
      where: { id: "admin-cadence" },
      update: {},
      create: { id: "admin-cadence", name: "Admin", email: "admin-cadence@example.test" },
    });
    await prisma.eventAdmin.create({ data: { eventId: event.id, userId: "admin-cadence" } });
    const season = await seedUpcoming(event.id, "2026-11-20T00:00:00Z");

    expect(await notifyUpcomingSeasons(event.id, NOW)).toBe(1);
    expect(await notifyUpcomingSeasons(event.id, NOW)).toBe(0);

    const jobs = await prisma.notificationJob.findMany({ where: { eventId: event.id, type: "season_prep" } });
    expect(jobs).toHaveLength(1);
    const payload = JSON.parse(jobs[0].payload);
    expect(payload.key).toBe("seasonPrepBody");
    expect(payload.params).toEqual({ season: "Next" });
    expect(payload.url).toBe(`/events/${event.id}/seasons/${season.id}`);
    expect([...payload.recipientUserIds].sort()).toEqual(["admin-cadence", "owner-cadence"]);
    await prisma.user.delete({ where: { id: "admin-cadence" } });
  });

  it("stays quiet while the Season is further away than the warning window", async () => {
    const event = await seedEvent("quarterly");
    await seedUpcoming(event.id, "2026-12-30T00:00:00Z");
    expect(await notifyUpcomingSeasons(event.id, NOW)).toBe(0);
  });

  it("does not warn about a Season that already opened", async () => {
    const event = await seedEvent("quarterly");
    await seedUpcoming(event.id, "2026-11-01T00:00:00Z");
    expect(await notifyUpcomingSeasons(event.id, NOW)).toBe(0);
  });
});

describe("runSeasonCadenceSweep", () => {
  it("creates missing Seasons for cadence events only and skips archived ones", async () => {
    const live = await seedEvent("quarterly");
    const archived = await seedEvent("quarterly");
    await prisma.event.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
    const manual = await seedEvent(null);

    const result = await runSeasonCadenceSweep(NOW);

    expect(result).toMatchObject({ examined: 1, created: 2, failed: 0 });
    expect(await prisma.season.count({ where: { eventId: live.id } })).toBe(2);
    expect(await prisma.season.count({ where: { eventId: archived.id } })).toBe(0);
    expect(await prisma.season.count({ where: { eventId: manual.id } })).toBe(0);
  });
});

