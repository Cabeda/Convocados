import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "./db.server";
import {
  crewIdentityStatus,
  normalizeCrewName,
  previewCrewIdentity,
  suggestCrewRenameMerges,
  type PreviewCrew,
} from "./persistentCrews";

/**
 * Slice 7 of #2339: the opt-in, one-shot Event Crew migration.
 *
 * Preview is read-only. `run` folds same-name legacy Crews automatically and
 * applies only the rename merges the organizer explicitly confirms. `undo` and
 * `split` reverse the run until the first post-migration entry is approved.
 * Every action appends to EventLog; the run log carries the exact pre-migration
 * snapshot, so reverse paths need no extra tables.
 */

export class CrewMigrationError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface ConfirmedRename {
  crewIds: string[];
  targetName: string;
}

export interface MigrationPreview {
  eventId: string;
  canRun: boolean;
  blockers: string[];
  sameNameMerges: ReturnType<typeof previewCrewIdentity>;
  renameSuggestions: ReturnType<typeof suggestCrewRenameMerges>;
  dormantImports: Array<{ crewId: string; name: string; legacyCrewIds: string[] }>;
  excludedCancelled: Array<{ crewId: string; name: string; seasonId: string }>;
  alreadyMigrated: boolean;
  undoAllowed: boolean;
}

type Db = typeof prisma | Prisma.TransactionClient;

type LoadedCrew = {
  id: string;
  seasonId: string | null;
  eventId: string | null;
  name: string;
  sortOrder: number;
  status: string;
  lookingForPlayers: boolean;
  captainMembershipId: string | null;
  captainEventPlayerId: string | null;
  deputyEventPlayerId: string | null;
  standingTeamId: string | null;
  createdAt: Date;
  season: { id: string; status: string } | null;
};

type LegacyCrew = Omit<LoadedCrew, "createdAt" | "season">;

interface Snapshot {
  migrationId: string;
  legacyCrews: LegacyCrew[];
  memberships: Array<{ id: string; crewId: string | null; seasonEntryId: string | null }>;
  proposals: Array<{ id: string; targetCrewId: string | null; approvedCrewId: string | null }>;
  poolMembers: Array<{ id: string; crewId: string; eventPlayerId: string; addedAt: Date }>;
  groups: Array<{ survivorId: string; legacyCrewIds: string[] }>;
}

interface IdentityGroup {
  survivor: LoadedCrew;
  crew: LoadedCrew[];
  name: string;
  status: "active" | "dormant";
}

const LIVE_SEASONS = new Set(["registration", "active", "review"]);

function toLegacyCrew(crew: LoadedCrew): LegacyCrew {
  return {
    id: crew.id,
    seasonId: crew.seasonId,
    eventId: crew.eventId,
    name: crew.name,
    sortOrder: crew.sortOrder,
    status: crew.status,
    lookingForPlayers: crew.lookingForPlayers,
    captainMembershipId: crew.captainMembershipId,
    captainEventPlayerId: crew.captainEventPlayerId,
    deputyEventPlayerId: crew.deputyEventPlayerId,
    standingTeamId: crew.standingTeamId,
  };
}

function loadCrews(db: Db, eventId: string): Promise<LoadedCrew[]> {
  return db.crew.findMany({
    where: { OR: [{ season: { eventId } }, { eventId }] },
    include: { season: { select: { id: true, status: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

function previewInput(crews: readonly LoadedCrew[], eventId: string): PreviewCrew[] {
  return crews.map((crew) => ({
    id: crew.id,
    name: crew.name,
    eventId,
    seasonStatus: crew.season?.status,
  }));
}

/** Group eligible legacy Crews into persistent identities. */
function groupIdentities(
  eventId: string,
  eligible: readonly LoadedCrew[],
  sameNameMerges: ReturnType<typeof previewCrewIdentity>,
  confirmedRenames: readonly ConfirmedRename[],
): IdentityGroup[] {
  const byId = new Map(eligible.map((crew) => [crew.id, crew]));
  const parent = new Map(eligible.map((crew) => [crew.id, crew.id]));
  const find = (id: string): string => {
    let root = id;
    let next = parent.get(root) ?? root;
    while (next !== root) {
      root = next;
      next = parent.get(root) ?? root;
    }
    let cursor = id;
    while (cursor !== root) {
      const parentId = parent.get(cursor) ?? root;
      parent.set(cursor, root);
      cursor = parentId;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  for (const group of sameNameMerges) {
    for (const id of group.crewIds.slice(1)) union(group.crewIds[0], id);
  }
  const canonical = new Map<string, string>();
  const claimed = new Set<string>();
  for (const rename of confirmedRenames) {
    if (!rename || typeof rename !== "object") {
      throw new CrewMigrationError("Confirmed rename merges must be objects.", 400);
    }
    if (!Array.isArray(rename.crewIds) || rename.crewIds.length < 2) {
      throw new CrewMigrationError("A confirmed rename merge needs at least two Crew ids.", 400);
    }
    const targetName = typeof rename.targetName === "string" ? rename.targetName.trim() : "";
    if (!targetName || targetName.length > 50 || !normalizeCrewName(targetName)) {
      throw new CrewMigrationError("A confirmed rename merge needs a valid target name.", 400);
    }
    for (const id of rename.crewIds) {
      if (typeof id !== "string" || !byId.has(id) || claimed.has(id)) {
        throw new CrewMigrationError("Confirmed rename merge ids must be distinct, eligible Crews.", 400);
      }
      claimed.add(id);
    }
    for (const id of rename.crewIds.slice(1)) union(rename.crewIds[0], id);
    canonical.set(find(rename.crewIds[0]), targetName);
  }
  const byRoot = new Map<string, LoadedCrew[]>();
  for (const crew of eligible) {
    const root = find(crew.id);
    const list = byRoot.get(root) ?? [];
    list.push(crew);
    byRoot.set(root, list);
  }
  return [...byRoot.values()].map((crew) => {
    const sorted = [...crew].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    const survivor = sorted[0];
    const root = find(survivor.id);
    return {
      survivor,
      crew: sorted,
      name: canonical.get(root) ?? survivor.name,
      status: crewIdentityStatus(previewInput(sorted, eventId)),
    };
  });
}

async function findActiveMigration(db: Db, eventId: string) {
  const runLog = await db.eventLog.findFirst({
    where: { eventId, action: "crew_migration_run" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  if (!runLog) return null;
  const { migrationId, snapshot } = JSON.parse(runLog.details) as { migrationId: string; snapshot: Snapshot };
  const undone = await db.eventLog.count({
    where: { eventId, action: "crew_migration_undo", details: { contains: migrationId } },
  });
  return undone > 0 ? null : { migrationId, snapshot };
}

async function assertUndoWindowOpen(db: Db, eventId: string) {
  const approved = await db.seasonEntry.count({ where: { season: { eventId }, state: "approved" } });
  if (approved > 0) {
    throw new CrewMigrationError("A post-migration entry has been approved; undo and split are closed.", 409);
  }
}

export async function previewCrewMigration(eventId: string): Promise<MigrationPreview | null> {
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
  if (!event) return null;
  const [crews, pendingProposals, approvedEntries, active] = await Promise.all([
    loadCrews(prisma, eventId),
    prisma.crewProposal.count({ where: { season: { eventId }, status: "pending" } }),
    prisma.seasonEntry.count({ where: { season: { eventId }, state: "approved" } }),
    findActiveMigration(prisma, eventId),
  ]);
  const legacy = crews.filter((crew) => crew.seasonId !== null);
  const eligible = legacy.filter((crew) => crew.season?.status !== "cancelled");
  const input = previewInput(eligible, eventId);
  const sameNameMerges = previewCrewIdentity(input);
  const groups = groupIdentities(eventId, eligible, sameNameMerges, []);
  const blockers: string[] = [];
  if (pendingProposals > 0) {
    blockers.push(`${pendingProposals} pending legacy Crew proposal(s) must be resolved first.`);
  }
  if (active) blockers.push("This Event has already been migrated.");
  return {
    eventId,
    canRun: blockers.length === 0,
    blockers,
    sameNameMerges,
    renameSuggestions: suggestCrewRenameMerges(input),
    dormantImports: groups
      .filter((group) => group.status === "dormant")
      .map((group) => ({ crewId: group.survivor.id, name: group.name, legacyCrewIds: group.crew.map((c) => c.id) })),
    excludedCancelled: legacy
      .filter((crew) => crew.season?.status === "cancelled")
      .map((crew) => ({ crewId: crew.id, name: crew.name, seasonId: crew.seasonId ?? "" })),
    alreadyMigrated: !!active,
    undoAllowed: !!active && approvedEntries === 0,
  };
}

export async function runCrewMigration(
  eventId: string,
  actor: string | null,
  actorId: string | null,
  confirmedRenames: readonly ConfirmedRename[] = [],
) {
  return prisma.$transaction(async (tx) => {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!event) throw new CrewMigrationError("Event not found.", 404);
    await assertUndoWindowOpen(tx, eventId);
    if (await findActiveMigration(tx, eventId)) {
      throw new CrewMigrationError("This Event has already been migrated.", 409);
    }
    const pending = await tx.crewProposal.count({ where: { season: { eventId }, status: "pending" } });
    if (pending > 0) {
      throw new CrewMigrationError("Zero pending legacy Crew proposals are required before migration.", 409);
    }
    const crews = await loadCrews(tx, eventId);
    const eligible = crews.filter((crew) => crew.seasonId !== null && crew.season?.status !== "cancelled");
    const groups = groupIdentities(eventId, eligible, previewCrewIdentity(previewInput(eligible, eventId)), confirmedRenames);
    const migrationId = randomUUID();
    const snapshot: Snapshot = {
      migrationId,
      legacyCrews: eligible.map(toLegacyCrew),
      memberships: await tx.seasonMembership.findMany({
        where: { season: { eventId } },
        select: { id: true, crewId: true, seasonEntryId: true },
      }),
      proposals: await tx.crewProposal.findMany({
        where: { season: { eventId } },
        select: { id: true, targetCrewId: true, approvedCrewId: true },
      }),
      poolMembers: await tx.crewPoolMember.findMany({
        where: { crewId: { in: eligible.map((crew) => crew.id) } },
        select: { id: true, crewId: true, eventPlayerId: true, addedAt: true },
      }),
      groups: groups.map((group) => ({ survivorId: group.survivor.id, legacyCrewIds: group.crew.map((c) => c.id) })),
    };

    for (const group of groups) {
      const entryBySeason = new Map<string, string>();
      for (const crew of group.crew) {
        const seasonId = crew.seasonId ?? "";
        if (!LIVE_SEASONS.has(crew.season?.status ?? "") || entryBySeason.has(seasonId)) continue;
        const entry = await tx.seasonEntry.create({ data: { seasonId, crewId: group.survivor.id, state: "draft" } });
        entryBySeason.set(seasonId, entry.id);
      }
      const captainMembershipId = group.crew.find((crew) => crew.captainMembershipId)?.captainMembershipId ?? null;
      await tx.crew.update({
        where: { id: group.survivor.id },
        data: {
          eventId,
          seasonId: null,
          name: group.name,
          status: group.status,
          captainMembershipId,
        },
      });
      for (const crew of group.crew) {
        await tx.seasonMembership.updateMany({
          where: { crewId: crew.id },
          data: { crewId: group.survivor.id, seasonEntryId: entryBySeason.get(crew.seasonId ?? "") ?? null },
        });
        if (crew.id !== group.survivor.id) {
          await tx.crewProposal.updateMany({
            where: { targetCrewId: crew.id },
            data: { targetCrewId: group.survivor.id },
          });
          for (const member of await tx.crewPoolMember.findMany({
            where: { crewId: crew.id },
            select: { eventPlayerId: true, addedAt: true },
          })) {
            await tx.crewPoolMember.upsert({
              where: { crewId_eventPlayerId: { crewId: group.survivor.id, eventPlayerId: member.eventPlayerId } },
              update: {},
              create: { crewId: group.survivor.id, eventPlayerId: member.eventPlayerId, addedAt: member.addedAt },
            });
          }
          await tx.crew.delete({ where: { id: crew.id } });
        }
      }
    }

    await tx.eventLog.create({
      data: {
        eventId,
        action: "crew_migration_run",
        actor,
        actorId,
        details: JSON.stringify({
          migrationId,
          sameNameMerges: snapshot.groups.filter((g) => g.legacyCrewIds.length > 1),
          confirmedRenames,
          snapshot,
        }),
      },
    });
    for (const rename of confirmedRenames) {
      await tx.eventLog.create({
        data: {
          eventId,
          action: "crew_migration_rename_merge",
          actor,
          actorId,
          details: JSON.stringify({ migrationId, crewIds: rename.crewIds, targetName: rename.targetName.trim() }),
        },
      });
    }
    return { migrationId, createdEntries: await tx.seasonEntry.count({ where: { season: { eventId } } }) };
  });
}

/** Restore the exact pre-migration rows for the supplied subset of legacy Crews. */
async function restoreLegacy(
  tx: Prisma.TransactionClient,
  snapshot: Snapshot,
  legacyIds: Set<string>,
  survivorIds: string[],
) {
  await tx.seasonEntry.deleteMany({ where: { crewId: { in: survivorIds } } });
  // Detach proposals first: targetCrewId cascades on Crew delete.
  await tx.crewProposal.updateMany({
    where: { OR: [{ targetCrewId: { in: survivorIds } }, { approvedCrewId: { in: survivorIds } }] },
    data: { targetCrewId: null, approvedCrewId: null },
  });
  await tx.crew.deleteMany({ where: { id: { in: survivorIds } } });
  await tx.crew.createMany({ data: snapshot.legacyCrews.filter((crew) => legacyIds.has(crew.id)) });
  for (const membership of snapshot.memberships.filter((m) => legacyIds.has(m.crewId ?? ""))) {
    await tx.seasonMembership.update({
      where: { id: membership.id },
      data: { crewId: membership.crewId, seasonEntryId: null },
    });
  }
  for (const proposal of snapshot.proposals) {
    const data: { targetCrewId?: string | null; approvedCrewId?: string | null } = {};
    if (proposal.targetCrewId && legacyIds.has(proposal.targetCrewId)) data.targetCrewId = proposal.targetCrewId;
    if (proposal.approvedCrewId && legacyIds.has(proposal.approvedCrewId)) data.approvedCrewId = proposal.approvedCrewId;
    if (Object.keys(data).length > 0) await tx.crewProposal.update({ where: { id: proposal.id }, data });
  }
  const pool = snapshot.poolMembers.filter((member) => legacyIds.has(member.crewId));
  if (pool.length > 0) await tx.crewPoolMember.createMany({ data: pool });
}

export async function undoCrewMigration(eventId: string, actor: string | null, actorId: string | null) {
  return prisma.$transaction(async (tx) => {
    await assertUndoWindowOpen(tx, eventId);
    const active = await findActiveMigration(tx, eventId);
    if (!active) throw new CrewMigrationError("No active Crew migration to undo.", 409);
    const splitLogs = await tx.eventLog.findMany({
      where: { eventId, action: "crew_migration_split", details: { contains: active.migrationId } },
    });
    const splitSurvivors = new Set(
      splitLogs.map((log) => (JSON.parse(log.details) as { crewId: string }).crewId),
    );
    const remaining = active.snapshot.groups.filter((group) => !splitSurvivors.has(group.survivorId));
    const legacyIds = new Set(remaining.flatMap((group) => group.legacyCrewIds));
    await restoreLegacy(tx, active.snapshot, legacyIds, remaining.map((group) => group.survivorId));
    await tx.eventLog.create({
      data: {
        eventId,
        action: "crew_migration_undo",
        actor,
        actorId,
        details: JSON.stringify({ migrationId: active.migrationId }),
      },
    });
    return { undone: true, migrationId: active.migrationId };
  });
}

export async function splitCrewMigration(
  eventId: string,
  crewId: string,
  actor: string | null,
  actorId: string | null,
) {
  return prisma.$transaction(async (tx) => {
    await assertUndoWindowOpen(tx, eventId);
    const active = await findActiveMigration(tx, eventId);
    if (!active) throw new CrewMigrationError("No active Crew migration to split.", 409);
    const splitLogs = await tx.eventLog.findMany({
      where: { eventId, action: "crew_migration_split", details: { contains: active.migrationId } },
    });
    if (splitLogs.some((log) => (JSON.parse(log.details) as { crewId: string }).crewId === crewId)) {
      throw new CrewMigrationError("This Crew has already been split.", 409);
    }
    const group = active.snapshot.groups.find((g) => g.survivorId === crewId && g.legacyCrewIds.length > 1);
    if (!group) throw new CrewMigrationError("Crew is not a merged identity from this migration.", 409);
    await restoreLegacy(tx, active.snapshot, new Set(group.legacyCrewIds), [crewId]);
    await tx.eventLog.create({
      data: {
        eventId,
        action: "crew_migration_split",
        actor,
        actorId,
        details: JSON.stringify({ migrationId: active.migrationId, crewId, legacyCrewIds: group.legacyCrewIds }),
      },
    });
    return { split: true, crewId, legacyCrewIds: group.legacyCrewIds };
  });
}
