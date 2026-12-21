import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { prisma } from "~/lib/db.server";
import { normalizeCrewName, previewCrewIdentity, canJoinCrewPool } from "~/lib/persistentCrews";

/**
 * Slice 1 of #2339 is a schema slice: the rules are preview-only and there are
 * no HTTP/UI writers yet. Coverage therefore splits into (a) pure rule tests,
 * (b) a migration fixture that proves the legacy Crew rows are backfilled, and
 * (c) direct Prisma tests of the new columns, tables and cascade/reverse paths.
 */

// ── (a) Preview rules — no writes, shareable with :app and :wear ─────────────
describe("previewCrewIdentity (preview only)", () => {
  it("folds case, whitespace and diacritics within one Event", () => {
    const merges = previewCrewIdentity([
      { id: "a", name: "Águas  Vivas", eventId: "e1" },
      { id: "b", name: "aguas vivas", eventId: "e1" },
      { id: "c", name: " AGUAS VIVAS ", eventId: "e1" },
    ]);
    expect(merges).toEqual([
      { eventId: "e1", normalizedName: "aguas vivas", crewIds: ["a", "b", "c"] },
    ]);
  });

  it("never merges across Events", () => {
    expect(previewCrewIdentity([
      { id: "a", name: "North", eventId: "e1" },
      { id: "b", name: "North", eventId: "e2" },
    ])).toEqual([]);
  });

  it("excludes Crews whose origin Season is cancelled", () => {
    expect(previewCrewIdentity([
      { id: "a", name: "North", eventId: "e1", seasonStatus: "active" },
      { id: "b", name: "North", eventId: "e1", seasonStatus: "cancelled" },
    ])).toEqual([]);
  });

  it("never merges unscoped legacy Crews (no Event)", () => {
    expect(previewCrewIdentity([
      { id: "a", name: "North", eventId: null },
      { id: "b", name: "North", eventId: null },
    ])).toEqual([]);
  });

  it("ignores names that fold to empty and keeps singletons out", () => {
    expect(normalizeCrewName("   \u00a0 ")).toBe("");
    expect(previewCrewIdentity([
      { id: "a", name: "  ", eventId: "e1" },
      { id: "b", name: "Solo", eventId: "e1" },
    ])).toEqual([]);
    expect(previewCrewIdentity([])).toEqual([]);
  });

  it("returns a deterministic order independent of input order", () => {
    const crews = [
      { id: "z", name: "Zeta", eventId: "e1" },
      { id: "y", name: "zeta", eventId: "e1" },
      { id: "a", name: "Alpha", eventId: "e1" },
      { id: "b", name: "alpha", eventId: "e1" },
      { id: "c", name: "Beta", eventId: "e2" },
      { id: "d", name: "beta", eventId: "e2" },
    ];
    expect(previewCrewIdentity(crews)).toEqual(previewCrewIdentity([...crews].reverse()));
    expect(previewCrewIdentity(crews)).toEqual([
      { eventId: "e1", normalizedName: "alpha", crewIds: ["a", "b"] },
      { eventId: "e1", normalizedName: "zeta", crewIds: ["y", "z"] },
      { eventId: "e2", normalizedName: "beta", crewIds: ["c", "d"] },
    ]);
  });
});

describe("canJoinCrewPool (application-level gate)", () => {
  it("admits an account-linked EventPlayer of the same Event", () => {
    expect(canJoinCrewPool({ eventId: "e1", userId: "u1" }, "e1")).toBe(true);
  });

  it("rejects a player without an account", () => {
    expect(canJoinCrewPool({ eventId: "e1", userId: null }, "e1")).toBe(false);
  });

  it("rejects a player from another Event", () => {
    expect(canJoinCrewPool({ eventId: "e2", userId: "u1" }, "e1")).toBe(false);
  });
});

// ── (b) Migration fixture — backfill is the one-way door's risk ──────────────
describe("20261214120000_persistent_crews migration", () => {
  it("backfills every legacy Crew's Event from its origin Season and keeps its data", () => {
    const sql = readFileSync(
      join(process.cwd(), "prisma/migrations/20261214120000_persistent_crews/migration.sql"),
      "utf8",
    );
    const db = new Database(":memory:");
    try {
      db.exec(`
        CREATE TABLE "Event" ("id" TEXT NOT NULL PRIMARY KEY);
        CREATE TABLE "Season" ("id" TEXT NOT NULL PRIMARY KEY, "eventId" TEXT NOT NULL REFERENCES "Event"("id"));
        CREATE TABLE "EventPlayer" ("id" TEXT NOT NULL PRIMARY KEY);
        CREATE TABLE "StandingTeam" ("id" TEXT NOT NULL PRIMARY KEY);
        CREATE TABLE "SeasonMembership" ("id" TEXT NOT NULL PRIMARY KEY);
        CREATE TABLE "Crew" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "seasonId" TEXT NOT NULL REFERENCES "Season"("id"),
          "name" TEXT NOT NULL,
          "sortOrder" INTEGER NOT NULL DEFAULT 0,
          "captainMembershipId" TEXT REFERENCES "SeasonMembership"("id"),
          "standingTeamId" TEXT REFERENCES "StandingTeam"("id"),
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" DATETIME NOT NULL
        );
      `);
      db.prepare('INSERT INTO "Event" ("id") VALUES (?)').run("event-1");
      db.prepare('INSERT INTO "Season" ("id", "eventId") VALUES (?, ?)').run("season-1", "event-1");
      db.prepare('INSERT INTO "Crew" ("id", "seasonId", "name", "sortOrder", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)')
        .run("crew-1", "season-1", "North", 2, "2026-01-01 00:00:00", "2026-01-02 00:00:00");

      db.exec(sql);

      const row = db.prepare('SELECT "eventId", "seasonId", "name", "sortOrder", "status", "lookingForPlayers", "captainEventPlayerId", "deputyEventPlayerId" FROM "Crew" WHERE "id" = ?').get("crew-1") as Record<string, unknown>;
      expect(row.eventId).toBe("event-1");
      expect(row.seasonId).toBe("season-1");
      expect(row.name).toBe("North");
      expect(row.sortOrder).toBe(2);
      expect(row.status).toBe("active");
      expect(row.lookingForPlayers).toBe(0);
      expect(row.captainEventPlayerId).toBeNull();
      expect(row.deputyEventPlayerId).toBeNull();

      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
      expect(tables.map((t) => t.name)).toContain("CrewPoolMember");
      expect(tables.map((t) => t.name)).toContain("SeasonEntry");
      expect(db.prepare('SELECT COUNT(*) AS n FROM "CrewPoolMember"').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT COUNT(*) AS n FROM "SeasonEntry"').get()).toEqual({ n: 0 });
      const membershipColumns = db.prepare('PRAGMA table_info("SeasonMembership")').all() as Array<{ name: string }>;
      expect(membershipColumns.map((c) => c.name)).toContain("seasonEntryId");
    } finally {
      db.close();
    }
  });
});

// ── (c) Live schema paths through the seam ───────────────────────────────────
async function seed() {
  const user = await prisma.user.create({ data: { id: "pc-user", name: "Captain", email: "pc-user@example.test" } });
  const event = await prisma.event.create({
    data: { title: "Persistent Crews", location: "Court", dateTime: new Date(Date.now() + 86400_000), ownerId: user.id },
  });
  const season = await prisma.season.create({
    data: {
      eventId: event.id,
      name: "Season",
      status: "registration",
      registrationOpensAt: new Date(Date.now() - 86400_000),
      registrationClosesAt: new Date(Date.now() + 86400_000),
    },
  });
  const player = await prisma.eventPlayer.create({ data: { eventId: event.id, name: "Player", userId: user.id } });
  const membership = await prisma.seasonMembership.create({
    data: { seasonId: season.id, eventPlayerId: player.id, userId: user.id },
  });
  return { user, event, season, player, membership };
}

beforeEach(async () => {
  await prisma.seasonEntry.deleteMany();
  await prisma.crewPoolMember.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.season.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("persistent Crew identity columns", () => {
  it("creates with persistent-state defaults and no captain/deputy", async () => {
    const { season } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    expect(crew.status).toBe("active");
    expect(crew.lookingForPlayers).toBe(false);
    expect(crew.eventId).toBeNull();
    expect(crew.captainEventPlayerId).toBeNull();
    expect(crew.deputyEventPlayerId).toBeNull();
  });

  it("updates state, looking-for-players and the persistent captain/deputy", async () => {
    const { season, player } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    const updated = await prisma.crew.update({
      where: { id: crew.id },
      data: { status: "dormant", lookingForPlayers: true, captainEventPlayerId: player.id, deputyEventPlayerId: player.id },
    });
    expect(updated).toMatchObject({ status: "dormant", lookingForPlayers: true, captainEventPlayerId: player.id, deputyEventPlayerId: player.id });
  });

  it("clears captain/deputy when the EventPlayer is deleted (reverse operation)", async () => {
    const { season, player } = await seed();
    const crew = await prisma.crew.create({
      data: { seasonId: season.id, name: "North", sortOrder: 0, captainEventPlayerId: player.id, deputyEventPlayerId: player.id },
    });
    await prisma.eventPlayer.delete({ where: { id: player.id } });
    const after = await prisma.crew.findUniqueOrThrow({ where: { id: crew.id } });
    expect(after.captainEventPlayerId).toBeNull();
    expect(after.deputyEventPlayerId).toBeNull();
  });

  it("keeps the legacy Season link and cascades Crew deletion from the Season", async () => {
    const { season } = await seed();
    await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    await prisma.season.delete({ where: { id: season.id } });
    expect(await prisma.crew.count()).toBe(0);
  });

  it("cascades an Event-scoped Crew deletion from the Event", async () => {
    const { event } = await seed();
    await prisma.crew.create({ data: { eventId: event.id, name: "Scoped", sortOrder: 0 } });
    await prisma.event.delete({ where: { id: event.id } });
    expect(await prisma.crew.count()).toBe(0);
  });
});

describe("Crew pool (M2M)", () => {
  it("joins a player once, rejects a duplicate, and starts empty", async () => {
    const { season, player } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    expect(await prisma.crewPoolMember.count({ where: { crewId: crew.id } })).toBe(0);
    await prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: player.id } });
    await expect(prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: player.id } })).rejects.toThrow();
    expect(await prisma.crewPoolMember.count({ where: { crewId: crew.id } })).toBe(1);
  });

  it("cascades pool deletion from both sides (crew delete, EventPlayer delete)", async () => {
    const { season, player } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    await prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: player.id } });
    await prisma.eventPlayer.delete({ where: { id: player.id } });
    expect(await prisma.crewPoolMember.count()).toBe(0);

    const second = await prisma.eventPlayer.create({ data: { eventId: season.eventId, name: "Second" } });
    await prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: second.id } });
    await prisma.crew.delete({ where: { id: crew.id } });
    expect(await prisma.crewPoolMember.count()).toBe(0);
  });
});

describe("SeasonEntry", () => {
  it("defaults to draft, freezes a display name and goal, and is unique per Season/Crew", async () => {
    const { season } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    const entry = await prisma.seasonEntry.create({
      data: { seasonId: season.id, crewId: crew.id, state: "approved", displayName: "North Stars", goal: "Playoffs" },
    });
    expect(entry.state).toBe("approved");
    expect(entry.displayName).toBe("North Stars");
    expect(entry.goal).toBe("Playoffs");
    await expect(prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: crew.id } })).rejects.toThrow();
    const draft = await prisma.seasonEntry.create({
      data: { seasonId: season.id, crewId: (await prisma.crew.create({ data: { seasonId: season.id, name: "South", sortOrder: 1 } })).id },
    });
    expect(draft.state).toBe("draft");
    expect(draft.displayName).toBeNull();
  });

  it("links a confirmed roster and keeps the membership when the entry is removed", async () => {
    const { membership } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: membership.seasonId, name: "North", sortOrder: 0 } });
    const entry = await prisma.seasonEntry.create({ data: { seasonId: membership.seasonId, crewId: crew.id } });
    await prisma.seasonMembership.update({ where: { id: membership.id }, data: { seasonEntryId: entry.id } });
    expect((await prisma.seasonMembership.findUniqueOrThrow({ where: { id: membership.id } })).seasonEntryId).toBe(entry.id);

    await prisma.seasonEntry.delete({ where: { id: entry.id } });
    const after = await prisma.seasonMembership.findUniqueOrThrow({ where: { id: membership.id } });
    expect(after.seasonEntryId).toBeNull();
    expect(after.id).toBe(membership.id);
  });

  it("cascades the entry when its Crew is deleted", async () => {
    const { season } = await seed();
    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "North", sortOrder: 0 } });
    await prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: crew.id } });
    await prisma.crew.delete({ where: { id: crew.id } });
    expect(await prisma.seasonEntry.count()).toBe(0);
  });
});
