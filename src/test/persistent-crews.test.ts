import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "~/lib/db.server";
import {
  canJoinCrewPool,
  normalizeCrewName,
  previewCrewIdentity,
  type CrewIdentityPreviewRow,
} from "~/lib/persistentCrews";

function row(partial: Partial<CrewIdentityPreviewRow>): CrewIdentityPreviewRow {
  return {
    id: "crew-1",
    eventId: "event-1",
    name: "Crew",
    seasonId: "season-1",
    seasonStatus: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

describe("normalizeCrewName", () => {
  it("folds case, surrounding whitespace and accents into one identity", () => {
    expect(normalizeCrewName("  ÁGUIAS ")).toBe("aguias");
    expect(normalizeCrewName("São Paulo")).toBe("sao paulo");
  });

  it("collapses repeated inner whitespace", () => {
    expect(normalizeCrewName("North   Stars")).toBe("north stars");
  });

  it("normalizes a blank name to empty", () => {
    expect(normalizeCrewName("   ")).toBe("");
  });
});

describe("canJoinCrewPool", () => {
  it("admits only account-linked EventPlayers", () => {
    expect(canJoinCrewPool({ userId: "user-1" })).toBe(true);
    expect(canJoinCrewPool({ userId: null })).toBe(false);
  });
});

describe("previewCrewIdentity", () => {
  it("reports same-event crews whose names normalize equal, oldest first", () => {
    const preview = previewCrewIdentity([
      row({ id: "crew-2", name: "AGUIAS ", seasonId: "season-2", createdAt: "2026-02-01T00:00:00.000Z" }),
      row({ id: "crew-3", name: "aguias", seasonId: null, seasonStatus: null }),
      row({ id: "crew-1", name: "Águias", seasonStatus: "registration" }),
    ]);

    expect(preview.merges).toEqual([
      { eventId: "event-1", normalizedName: "aguias", crewIds: ["crew-1", "crew-3", "crew-2"], seasonIds: ["season-1", "season-2"] },
    ]);
    expect(preview.cancelledExcludedIds).toEqual([]);
    expect(preview.unscopedIds).toEqual([]);
  });

  it("excludes cancelled Seasons from identity instead of merging them in", () => {
    const preview = previewCrewIdentity([
      row({ id: "dead-crew", name: "AGUIAS", seasonId: "season-9", seasonStatus: "cancelled", createdAt: "2026-03-01T00:00:00.000Z" }),
      row({ id: "live-crew", name: "Águias", seasonStatus: "active", createdAt: "2026-01-01T00:00:00.000Z" }),
    ]);

    expect(preview.merges).toEqual([]);
    expect(preview.cancelledExcludedIds).toEqual(["dead-crew"]);
    expect(preview.unscopedIds).toEqual([]);
  });

  it("never merges crews that have no Event scope", () => {
    const preview = previewCrewIdentity([
      row({ id: "unscoped-b", eventId: null, seasonId: null, seasonStatus: null, createdAt: "2026-02-01T00:00:00.000Z" }),
      row({ id: "unscoped-a", eventId: null, seasonId: null, seasonStatus: null, createdAt: "2026-01-01T00:00:00.000Z" }),
    ]);

    expect(preview.merges).toEqual([]);
    expect(preview.unscopedIds).toEqual(["unscoped-a", "unscoped-b"]);
  });

  it("keeps the same name in different Events apart", () => {
    const preview = previewCrewIdentity([
      row({ id: "crew-a", eventId: "event-1" }),
      row({ id: "crew-b", eventId: "event-2" }),
    ]);

    expect(preview.merges).toEqual([]);
  });

  it("orders merge groups by Event, then normalized name", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const preview = previewCrewIdentity([
      row({ id: "e2-b2", eventId: "event-2", name: "beta", createdAt: at }),
      row({ id: "e1-z2", eventId: "event-1", name: "Zed", createdAt: at }),
      row({ id: "e2-b1", eventId: "event-2", name: "Beta", createdAt: at }),
      row({ id: "e1-a2", eventId: "event-1", name: "alpha ", createdAt: at }),
      row({ id: "e1-z1", eventId: "event-1", name: "zed", createdAt: at }),
      row({ id: "e1-a1", eventId: "event-1", name: "Alpha", createdAt: at }),
    ]);

    expect(preview.merges.map((group) => `${group.eventId}:${group.normalizedName}`)).toEqual([
      "event-1:alpha",
      "event-1:zed",
      "event-2:beta",
    ]);
  });

  it("previews nothing for no rows", () => {
    expect(previewCrewIdentity([])).toEqual({ merges: [], cancelledExcludedIds: [], unscopedIds: [] });
  });
});

async function seed() {
  await prisma.user.create({ data: { id: "pc-user-1", name: "Player One", email: "pc-user-1@example.test" } });
  await prisma.user.create({ data: { id: "pc-user-2", name: "Player Two", email: "pc-user-2@example.test" } });
  const event = await prisma.event.create({
    data: {
      title: "Persistent Crew Event",
      location: "Pitch A",
      dateTime: new Date(Date.now() + 86400_000),
    },
  });
  const season = await prisma.season.create({
    data: {
      eventId: event.id,
      name: "Persistent Season",
      registrationOpensAt: new Date(Date.now() - 86400_000),
      registrationClosesAt: new Date(Date.now() + 86400_000),
    },
  });
  const linked = await prisma.eventPlayer.create({
    data: { eventId: event.id, name: "Linked Player", userId: "pc-user-1" },
  });
  const deputy = await prisma.eventPlayer.create({
    data: { eventId: event.id, name: "Deputy Player", userId: "pc-user-2" },
  });
  const anonymous = await prisma.eventPlayer.create({
    data: { eventId: event.id, name: "Guest Player" },
  });
  return { event, season, linked, deputy, anonymous };
}

beforeEach(async () => {
  await prisma.seasonEntry.deleteMany();
  await prisma.crewPoolMember.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.season.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
});

describe("Persistent Crew schema (#2385)", () => {
  it("creates a persistent Crew with no Season, Event-scoped with captain and deputy", async () => {
    const { event, linked, deputy, anonymous } = await seed();

    const crew = await prisma.crew.create({
      data: {
        eventId: event.id,
        name: "Águias",
        lookingForPlayers: true,
        captainEventPlayerId: linked.id,
        deputyEventPlayerId: deputy.id,
      },
    });

    expect(crew.seasonId).toBeNull();
    expect(crew.eventId).toBe(event.id);
    expect(crew.status).toBe("active");
    expect(crew.lookingForPlayers).toBe(true);
    expect(crew.captainEventPlayerId).toBe(linked.id);
    expect(crew.deputyEventPlayerId).toBe(deputy.id);
    // The pool gate reads the same account link the schema cannot express.
    expect(canJoinCrewPool(linked)).toBe(true);
    expect(canJoinCrewPool(anonymous)).toBe(false);
  });

  it("keeps the legacy per-Season Crew creatable with an unscoped Event", async () => {
    const { season } = await seed();

    const crew = await prisma.crew.create({ data: { seasonId: season.id, name: "Legacy", sortOrder: 0 } });

    expect(crew.seasonId).toBe(season.id);
    expect(crew.eventId).toBeNull();
    expect(crew.status).toBe("active");
    expect(crew.lookingForPlayers).toBe(false);
  });

  it("holds pool membership as an M2M between crews and players, once per pair", async () => {
    const { event, linked } = await seed();
    const crewA = await prisma.crew.create({ data: { eventId: event.id, name: "Crew A" } });
    const crewB = await prisma.crew.create({ data: { eventId: event.id, name: "Crew B" } });

    await prisma.crewPoolMember.create({ data: { crewId: crewA.id, eventPlayerId: linked.id } });
    await prisma.crewPoolMember.create({ data: { crewId: crewB.id, eventPlayerId: linked.id } });

    const player = await prisma.eventPlayer.findUniqueOrThrow({
      where: { id: linked.id },
      include: { crewPoolMemberships: true },
    });
    expect(player.crewPoolMemberships.map((member) => member.crewId).sort()).toEqual([crewA.id, crewB.id].sort());

    await expect(prisma.crewPoolMember.create({ data: { crewId: crewA.id, eventPlayerId: linked.id } })).rejects.toThrow();
  });

  it("registers a Crew into a Season once, with a frozen display name and optional goal", async () => {
    const { event, season, linked } = await seed();
    const crew = await prisma.crew.create({ data: { eventId: event.id, name: "Águias" } });
    const entry = await prisma.seasonEntry.create({
      data: {
        seasonId: season.id,
        crewId: crew.id,
        state: "approved",
        displayName: crew.name,
        goal: "Win the league",
        approvedAt: new Date(),
      },
    });
    const membership = await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: linked.id, userId: "pc-user-1", crewId: crew.id, seasonEntryId: entry.id },
      include: { seasonEntry: true },
    });
    expect(membership.seasonEntry?.displayName).toBe("Águias");

    await expect(prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: crew.id } })).rejects.toThrow();

    // Renaming the persistent Crew never rewrites an approved entry.
    await prisma.crew.update({ where: { id: crew.id }, data: { name: "Renamed" } });
    expect((await prisma.seasonEntry.findUniqueOrThrow({ where: { id: entry.id } })).displayName).toBe("Águias");

    const otherCrew = await prisma.crew.create({ data: { eventId: event.id, name: "Other" } });
    const draft = await prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: otherCrew.id } });
    expect(draft.state).toBe("draft");
    expect(draft.displayName).toBeNull();
    expect(draft.goal).toBeNull();
  });

  it("cascades pool and entry rows when a Crew is deleted, unlinking memberships", async () => {
    const { event, season, linked } = await seed();
    const crew = await prisma.crew.create({ data: { eventId: event.id, name: "Águias" } });
    const entry = await prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: crew.id, state: "approved", displayName: crew.name } });
    const membership = await prisma.seasonMembership.create({
      data: { seasonId: season.id, eventPlayerId: linked.id, userId: "pc-user-1", crewId: crew.id, seasonEntryId: entry.id },
    });
    await prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: linked.id } });

    await prisma.crew.delete({ where: { id: crew.id } });

    expect(await prisma.crewPoolMember.count()).toBe(0);
    expect(await prisma.seasonEntry.count()).toBe(0);
    const surviving = await prisma.seasonMembership.findUniqueOrThrow({ where: { id: membership.id } });
    expect(surviving.crewId).toBeNull();
    expect(surviving.seasonEntryId).toBeNull();
  });

  it("lets a persistent Crew survive its origin Season, and takes the entry with it", async () => {
    const { event, season } = await seed();
    const persistent = await prisma.crew.create({ data: { eventId: event.id, name: "Águias" } });
    await prisma.seasonEntry.create({ data: { seasonId: season.id, crewId: persistent.id } });
    const legacy = await prisma.crew.create({ data: { seasonId: season.id, name: "Legacy", sortOrder: 0 } });

    await prisma.season.delete({ where: { id: season.id } });

    expect(await prisma.crew.findUnique({ where: { id: persistent.id } })).not.toBeNull();
    expect(await prisma.crew.findUnique({ where: { id: legacy.id } })).toBeNull();
    expect(await prisma.seasonEntry.count()).toBe(0);
  });

  it("clears captain and deputy and pool rows when their EventPlayer is deleted", async () => {
    const { event, linked, deputy } = await seed();
    const crew = await prisma.crew.create({
      data: { eventId: event.id, name: "Águias", captainEventPlayerId: linked.id, deputyEventPlayerId: deputy.id },
    });
    await prisma.crewPoolMember.create({ data: { crewId: crew.id, eventPlayerId: linked.id } });

    await prisma.eventPlayer.delete({ where: { id: linked.id } });

    const surviving = await prisma.crew.findUniqueOrThrow({ where: { id: crew.id } });
    expect(surviving.captainEventPlayerId).toBeNull();
    expect(surviving.deputyEventPlayerId).toBe(deputy.id);
    expect(await prisma.crewPoolMember.count()).toBe(0);
  });

  it("takes its persistent Crews with the Event", async () => {
    const { event } = await seed();
    const crew = await prisma.crew.create({ data: { eventId: event.id, name: "Águias" } });

    await prisma.event.delete({ where: { id: event.id } });

    expect(await prisma.crew.findUnique({ where: { id: crew.id } })).toBeNull();
  });
});
