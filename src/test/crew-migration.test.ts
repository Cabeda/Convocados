import { describe, it, expect, beforeEach, vi } from "vitest";
import type * as AuthHelpersServer from "~/lib/auth.helpers.server";
import { getSession } from "~/lib/auth.helpers.server";
import { prisma } from "~/lib/db.server";
import { GET, POST } from "~/pages/api/events/[id]/crews/migration";
import { previewCrewMigration, runCrewMigration } from "~/lib/crewMigration.server";
import { suggestCrewRenameMerges, crewIdentityStatus } from "~/lib/persistentCrews";
import { resetRateLimitStore } from "~/lib/rateLimit.server";
import { resetApiRateLimitStore } from "~/lib/apiRateLimit.server";

/**
 * Slice 7 of #2339. Fixtures cover the six named migration cases (same-name
 * merge, rename merge, dormant import, cancelled exclusion, pending-proposal
 * block, undo/split window) plus every route and reverse path.
 */
vi.mock("~/lib/auth.helpers.server", async () => {
  const actual = await vi.importActual<typeof AuthHelpersServer>("~/lib/auth.helpers.server");
  return { ...actual, getSession: vi.fn() };
});
const mockGetSession = vi.mocked(getSession);

type Ctx = Parameters<typeof POST>[0];
function ctx(eventId: string, method: "GET" | "POST", body?: unknown): Ctx {
  const request = new Request(`http://localhost/api/events/${eventId}/crews/migration`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { params: { id: eventId }, request } as unknown as Ctx;
}

function sessionAs(userId: string) {
  mockGetSession.mockResolvedValue({ user: { id: userId, name: "Owner" } } as unknown as Awaited<ReturnType<typeof getSession>>);
}

function rawBody(eventId: string, text: string): Ctx {
  const request = new Request(`http://localhost/api/events/${eventId}/crews/migration`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: text,
  });
  return { params: { id: eventId }, request } as unknown as Ctx;
}

async function seed() {
  const owner = await prisma.user.create({ data: { id: "cm-owner", name: "Owner", email: "cm-owner@example.test" } });
  const other = await prisma.user.create({ data: { id: "cm-other", name: "Other", email: "cm-other@example.test" } });
  const event = await prisma.event.create({
    data: { id: "cm-event", title: "Migration", location: "Court", dateTime: new Date(Date.now() + 86400_000), ownerId: owner.id },
  });
  const past = await prisma.season.create({
    data: {
      id: "cm-past", eventId: event.id, name: "Past", status: "completed",
      registrationOpensAt: new Date(Date.now() - 4 * 86400_000),
      registrationClosesAt: new Date(Date.now() - 2 * 86400_000),
      completedAt: new Date(Date.now() - 86400_000),
    },
  });
  const current = await prisma.season.create({
    data: {
      id: "cm-current", eventId: event.id, name: "Current", status: "registration",
      registrationOpensAt: new Date(Date.now() - 86400_000),
      registrationClosesAt: new Date(Date.now() + 86400_000),
    },
  });
  const cancelled = await prisma.season.create({
    data: {
      id: "cm-cancelled", eventId: event.id, name: "Cancelled", status: "cancelled",
      registrationOpensAt: new Date(Date.now() - 4 * 86400_000),
      registrationClosesAt: new Date(Date.now() - 2 * 86400_000),
      cancelledAt: new Date(Date.now() - 86400_000),
    },
  });
  await prisma.eventPlayer.create({ data: { id: "cm-player", eventId: event.id, name: "Player", userId: owner.id } });
  await prisma.eventPlayer.create({ data: { id: "cm-player-2", eventId: event.id, name: "Player 2", userId: other.id } });
  sessionAs(owner.id);
  return { owner, other, event, past, current, cancelled };
}

async function seedCrew(opts: {
  id: string; seasonId: string; name: string; sortOrder?: number;
  status?: string; captainMembershipId?: string | null; createdAt?: Date;
}) {
  return prisma.crew.create({
    data: {
      id: opts.id, seasonId: opts.seasonId, eventId: "cm-event", name: opts.name,
      sortOrder: opts.sortOrder ?? 0, status: opts.status ?? "active",
      captainMembershipId: opts.captainMembershipId ?? null,
      createdAt: opts.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
    },
  });
}

async function seedMembership(
  id: string,
  seasonId: string,
  crewId: string | null = null,
  who: "owner" | "other" = "owner",
) {
  return prisma.seasonMembership.create({
    data: {
      id, seasonId,
      eventPlayerId: who === "owner" ? "cm-player" : "cm-player-2",
      userId: who === "owner" ? "cm-owner" : "cm-other",
      crewId,
    },
  });
}

beforeEach(async () => {
  await prisma.crewProposalMember.deleteMany();
  await prisma.crewProposalInvite.deleteMany();
  await prisma.crewProposal.deleteMany();
  await prisma.seasonEntry.deleteMany();
  await prisma.crewPoolMember.deleteMany();
  await prisma.seasonMembership.deleteMany();
  await prisma.crew.deleteMany();
  await prisma.eventLog.deleteMany();
  await prisma.season.deleteMany();
  await prisma.eventPlayer.deleteMany();
  await prisma.eventAdmin.deleteMany();
  await prisma.event.deleteMany();
  await prisma.user.deleteMany();
  resetRateLimitStore();
  resetApiRateLimitStore();
  vi.clearAllMocks();
});

describe("pure migration rules", () => {
  it("suggests prefix renames only for organizer confirmation, deterministically", () => {
    const crews = [
      { id: "b", name: "North Stars 2026", eventId: "e1" },
      { id: "a", name: "North", eventId: "e1" },
      { id: "c", name: "Águas", eventId: "e1" },
      { id: "d", name: "aguas vivas", eventId: "e1" },
      { id: "e", name: "North", eventId: "e2" },
      { id: "f", name: "North Stars", eventId: "e1", seasonStatus: "cancelled" },
      { id: "g", name: "No Event", eventId: null },
      { id: "h", name: "AB", eventId: "e1" },
      { id: "i", name: "ABC", eventId: "e1" },
    ];
    expect(suggestCrewRenameMerges(crews)).toEqual([
      { eventId: "e1", fromCrewId: "a", toCrewId: "b", fromName: "North", toName: "North Stars 2026" },
      { eventId: "e1", fromCrewId: "c", toCrewId: "d", fromName: "Águas", toName: "aguas vivas" },
    ]);
    expect(suggestCrewRenameMerges(crews)).toEqual(suggestCrewRenameMerges([...crews].reverse()));
  });

  it("marks an identity dormant unless a live Season or active legacy status exists", () => {
    expect(crewIdentityStatus([{ seasonStatus: "completed" }])).toBe("dormant");
    expect(crewIdentityStatus([{ seasonStatus: null }])).toBe("dormant");
    expect(crewIdentityStatus([{ seasonStatus: "registration", status: "dormant" }])).toBe("dormant");
    expect(crewIdentityStatus([{ seasonStatus: "completed" }, { seasonStatus: "active" }])).toBe("active");
  });
});

describe("authorization and route validation", () => {
  it("requires authentication, an Event, and owner/admin rights", async () => {
    const { other } = await seed();
    mockGetSession.mockResolvedValue(null);
    expect((await GET(ctx("cm-event", "GET"))).status).toBe(401);
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(401);

    sessionAs("cm-owner");
    expect((await GET(ctx("missing", "GET"))).status).toBe(404);

    sessionAs(other.id);
    expect((await GET(ctx("cm-event", "GET"))).status).toBe(403);
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(403);

    // An EventAdmin may run the migration.
    await prisma.eventAdmin.create({ data: { eventId: "cm-event", userId: other.id } });
    expect((await GET(ctx("cm-event", "GET"))).status).toBe(200);
  });

  it("returns a clean empty preview and rejects malformed requests", async () => {
    await seed();
    const previewRes = await GET(ctx("cm-event", "GET"));
    expect(await previewRes.json()).toEqual({
      preview: {
        eventId: "cm-event", canRun: true, blockers: [], sameNameMerges: [], renameSuggestions: [],
        dormantImports: [], excludedCancelled: [], alreadyMigrated: false, undoAllowed: false,
      },
    });
    expect((await POST(ctx("cm-event", "POST", { action: "noop" }))).status).toBe(400);
    expect((await POST(rawBody("cm-event", "{not json"))).status).toBe(400);
    expect((await POST(rawBody("cm-event", "[]"))).status).toBe(400);
    expect((await POST(ctx("cm-event", "POST", { action: "run", confirmedRenames: "bad" }))).status).toBe(400);
    expect((await POST(ctx("cm-event", "POST", { action: "split" }))).status).toBe(400);
    expect((await POST(ctx("cm-event", "POST", { action: "split", crewId: "c1" }))).status).toBe(409);
    await expect(runCrewMigration("missing", null, null)).rejects.toThrow("Event not found.");
    const emptyRun = await POST(ctx("cm-event", "POST", { action: "run" }));
    expect(emptyRun.status).toBe(200);
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(200);
  });
});

describe("preview fixtures", () => {
  it("reports same-name merges, rename suggestions, dormant imports, cancelled exclusion and the proposal block", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "North", sortOrder: 0 });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: " north ", sortOrder: 0 });
    await seedCrew({ id: "c3", seasonId: "cm-past", name: "Eagles", sortOrder: 1 });
    await seedCrew({ id: "c4", seasonId: "cm-current", name: "Eagles 2026", sortOrder: 1 });
    await seedCrew({ id: "c5", seasonId: "cm-cancelled", name: "North", sortOrder: 0 });
    await prisma.crewProposal.create({ data: { seasonId: "cm-current", name: "Pending", status: "pending" } });

    const res = await GET(ctx("cm-event", "GET"));
    const { preview } = await res.json();
    expect(preview.canRun).toBe(false);
    expect(preview.blockers).toHaveLength(1);
    expect(preview.sameNameMerges).toEqual([
      { eventId: "cm-event", normalizedName: "north", crewIds: ["c1", "c2"] },
    ]);
    expect(preview.renameSuggestions).toEqual([
      { eventId: "cm-event", fromCrewId: "c3", toCrewId: "c4", fromName: "Eagles", toName: "Eagles 2026" },
    ]);
    expect(preview.dormantImports).toEqual([]);
    expect(preview.excludedCancelled).toEqual([{ crewId: "c5", name: "North", seasonId: "cm-cancelled" }]);
    expect(await previewCrewMigration("missing")).toBeNull();
  });
});

describe("run fixtures", () => {
  it("automatically merges same-name Crews, keeps cancelled Seasons out, and logs the run", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "North", sortOrder: 0 });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: "Águas Vivas", sortOrder: 0 });
    await seedCrew({ id: "c3", seasonId: "cm-current", name: "aguas  vivas", sortOrder: 1 });
    await seedCrew({ id: "c4", seasonId: "cm-cancelled", name: "North", sortOrder: 0 });
    const m1 = await seedMembership("m1", "cm-current", "c2");
    const m2 = await seedMembership("m2", "cm-current", "c3", "other");
    await prisma.crewPoolMember.create({ data: { crewId: "c3", eventPlayerId: "cm-player" } });

    const res = await POST(ctx("cm-event", "POST", { action: "run" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ migrationId: expect.any(String), createdEntries: 1 });

    const crews = await prisma.crew.findMany();
    expect(crews).toHaveLength(3); // dormant singleton + merged active identity + untouched cancelled crew
    const merged = crews.find((crew) => crew.id === "c2")!;
    expect(merged).toMatchObject({ eventId: "cm-event", seasonId: null, name: "Águas Vivas", status: "active" });
    expect(crews.find((crew) => crew.id === "c1")?.status).toBe("dormant");
    expect(crews.find((crew) => crew.id === "c4")?.seasonId).toBe("cm-cancelled");
    const entry = await prisma.seasonEntry.findFirstOrThrow();
    expect(entry).toMatchObject({ seasonId: "cm-current", crewId: merged.id, state: "draft" });
    expect(await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m1.id } })).toMatchObject({ crewId: merged.id, seasonEntryId: null });
    expect(await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m2.id } })).toMatchObject({ crewId: merged.id, seasonEntryId: entry.id });
    expect(await prisma.crewPoolMember.count({ where: { crewId: merged.id } })).toBe(1);
    const log = await prisma.eventLog.findFirstOrThrow({ where: { action: "crew_migration_run" } });
    expect(log).toMatchObject({ eventId: "cm-event", actorId: "cm-owner", actor: "Owner" });
    expect(JSON.parse(log.details).snapshot.legacyCrews).toHaveLength(3);

    // Once per Event.
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(409);
    const preview = (await (await GET(ctx("cm-event", "GET"))).json()).preview;
    expect(preview.alreadyMigrated).toBe(true);
    expect(preview.undoAllowed).toBe(true);

    // Undo restores the pool row that was carried from the merged-away Crew.
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(200);
    expect(await prisma.crewPoolMember.findMany({ where: { crewId: "c3" } })).toHaveLength(1);
    expect(await prisma.crew.findUniqueOrThrow({ where: { id: "c3" } })).toMatchObject({ seasonId: "cm-current", name: "aguas  vivas" });
  });

  it("imports completed-Season and dormant Crews as dormant identities with no entry", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "Relics", status: "active" });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: "Sleeping", status: "dormant" });
    const preview = (await (await GET(ctx("cm-event", "GET"))).json()).preview;
    expect(preview.dormantImports.map((d: { crewId: string }) => d.crewId)).toEqual(["c1", "c2"]);

    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(200);
    expect(await prisma.crew.findMany({ where: { seasonId: null }, orderBy: { id: "asc" } })).toMatchObject([
      { id: "c1", status: "dormant" },
      { id: "c2", status: "dormant" },
    ]);
    expect(await prisma.seasonEntry.count()).toBe(0);
  });

  it("never applies a rename merge without explicit organizer confirmation", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "North", sortOrder: 0 });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: "North Stars", sortOrder: 0 });
    const m1 = await seedMembership("m1", "cm-past", "c1");

    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(200);
    expect(await prisma.crew.count({ where: { seasonId: null } })).toBe(2);
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(200);

    const res = await POST(ctx("cm-event", "POST", {
      action: "run",
      confirmedRenames: [{ crewIds: ["c1", "c2"], targetName: "North Stars" }],
    }));
    expect(res.status).toBe(200);
    expect(await prisma.crew.findMany({ where: { seasonId: null } })).toMatchObject([{ name: "North Stars" }]);
    expect((await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m1.id } })).crewId).toBe("c1");
    expect(await prisma.eventLog.count({ where: { action: "crew_migration_rename_merge" } })).toBe(1);
  });

  it("rejects invalid confirmed rename merges", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "North" });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: "North Stars" });
    await seedCrew({ id: "c3", seasonId: "cm-cancelled", name: "Other" });
    for (const renames of [
      [null],
      [{ crewIds: ["c1"], targetName: "North" }],
      [{ crewIds: ["c1", "c2"], targetName: "   " }],
      [{ crewIds: ["c1", "c2"], targetName: 123 }],
      [{ crewIds: ["c1", "c2"], targetName: "x".repeat(51) }],
      [{ crewIds: ["c1", "c3"], targetName: "North" }],
      [{ crewIds: ["c1", "c2"], targetName: "North" }, { crewIds: ["c2", "missing"], targetName: "X" }],
    ]) {
      expect((await POST(ctx("cm-event", "POST", { action: "run", confirmedRenames: renames }))).status).toBe(400);
    }
    expect(await prisma.crew.count({ where: { seasonId: null } })).toBe(0);
  });

  it("blocks the run while any pending legacy Crew proposal exists", async () => {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-current", name: "North" });
    const proposal = await prisma.crewProposal.create({ data: { seasonId: "cm-current", name: "Pending", status: "pending" } });
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(409);
    expect(await prisma.crew.findUniqueOrThrow({ where: { id: "c1" } })).toMatchObject({ seasonId: "cm-current", eventId: "cm-event" });
    expect(await prisma.eventLog.count({ where: { action: "crew_migration_run" } })).toBe(0);

    await prisma.crewProposal.update({ where: { id: proposal.id }, data: { status: "rejected" } });
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(200);
  });
});

describe("undo and split window", () => {
  async function seedMerged() {
    await seed();
    await seedCrew({ id: "c1", seasonId: "cm-past", name: "North", sortOrder: 0, createdAt: new Date("2026-01-01T00:00:00.000Z") });
    await seedCrew({ id: "c2", seasonId: "cm-current", name: "north", sortOrder: 0, createdAt: new Date("2026-02-01T00:00:00.000Z") });
    await seedCrew({ id: "c3", seasonId: "cm-current", name: "South", sortOrder: 1, createdAt: new Date("2026-01-01T00:00:00.000Z") });
    await seedCrew({ id: "c4", seasonId: "cm-past", name: "South", sortOrder: 1, createdAt: new Date("2026-02-01T00:00:00.000Z") });
    const m1 = await seedMembership("m1", "cm-past", "c1");
    const m2 = await seedMembership("m2", "cm-current", "c2");
    await prisma.crew.update({ where: { id: "c1" }, data: { captainMembershipId: m1.id } });
    await prisma.crewProposal.create({ data: { id: "p1", seasonId: "cm-current", name: "Proposal", status: "approved", targetCrewId: "c2" } });
    await prisma.crewProposal.create({ data: { id: "p2", seasonId: "cm-past", name: "Other Proposal", status: "rejected", targetCrewId: "c4" } });
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(200);
    return { m1, m2 };
  }

  it("undoes the whole run with exact legacy fidelity and records the audit log", async () => {
    const { m1, m2 } = await seedMerged();
    expect(await prisma.seasonEntry.count()).toBe(2);
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(200);
    expect(await prisma.crew.findMany({ where: { seasonId: null } })).toEqual([]);
    expect(await prisma.crew.findUniqueOrThrow({ where: { id: "c1" } })).toMatchObject({ captainMembershipId: m1.id });
    expect(await prisma.crew.findMany({ orderBy: { id: "asc" } })).toMatchObject([
      { id: "c1", seasonId: "cm-past", name: "North", sortOrder: 0 },
      { id: "c2", seasonId: "cm-current", name: "north", sortOrder: 0 },
      { id: "c3", seasonId: "cm-current", name: "South", sortOrder: 1 },
      { id: "c4", seasonId: "cm-past", name: "South", sortOrder: 1 },
    ]);
    expect(await prisma.seasonEntry.count()).toBe(0);
    expect(await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m1.id } })).toMatchObject({ crewId: "c1", seasonEntryId: null });
    expect(await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m2.id } })).toMatchObject({ crewId: "c2", seasonEntryId: null });
    expect(await prisma.crewProposal.findUniqueOrThrow({ where: { id: "p1" } })).toMatchObject({ targetCrewId: "c2" });
    expect(await prisma.crewProposal.findUniqueOrThrow({ where: { id: "p2" } })).toMatchObject({ targetCrewId: "c4" });
    expect(await prisma.eventLog.count({ where: { action: "crew_migration_undo" } })).toBe(1);
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(409);
    // A fresh run is possible after undo.
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(200);
  });

  it("splits one merged identity, then undoes the rest", async () => {
    const { m1 } = await seedMerged();
    const survivors = await prisma.crew.findMany({ where: { seasonId: null }, orderBy: { name: "asc" } });
    const north = survivors.find((crew) => crew.name === "North")!;
    const splitRes = await POST(ctx("cm-event", "POST", { action: "split", crewId: north.id }));
    expect(splitRes.status).toBe(200);
    expect(await prisma.crew.findMany({ where: { id: { in: ["c1", "c2"] } }, orderBy: { id: "asc" } })).toMatchObject([
      { id: "c1", seasonId: "cm-past", name: "North" },
      { id: "c2", seasonId: "cm-current", name: "north" },
    ]);
    expect(await prisma.seasonEntry.count()).toBe(1);
    expect((await prisma.seasonMembership.findUniqueOrThrow({ where: { id: m1.id } })).crewId).toBe("c1");
    expect((await POST(ctx("cm-event", "POST", { action: "split", crewId: north.id }))).status).toBe(409);
    expect((await POST(ctx("cm-event", "POST", { action: "split", crewId: "missing" }))).status).toBe(409);
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(200);
    expect(await prisma.seasonEntry.count()).toBe(0);
    expect(await prisma.crew.count()).toBe(4);
  });

  it("closes undo and split once a post-migration entry is approved", async () => {
    const survivors = await (async () => {
      await seedMerged();
      return prisma.crew.findMany({ where: { seasonId: null } });
    })();
    await prisma.seasonEntry.updateMany({ where: { crewId: { in: survivors.map((c) => c.id) } }, data: { state: "approved" } });
    expect((await POST(ctx("cm-event", "POST", { action: "undo" }))).status).toBe(409);
    expect((await POST(ctx("cm-event", "POST", { action: "split", crewId: survivors[0].id }))).status).toBe(409);
    expect((await POST(ctx("cm-event", "POST", { action: "run" }))).status).toBe(409);
    expect((await (await GET(ctx("cm-event", "GET"))).json()).preview.undoAllowed).toBe(false);
  });
});
