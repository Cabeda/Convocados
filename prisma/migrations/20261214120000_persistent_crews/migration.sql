-- Slice 1 of #2339 (owner-approved): a Crew becomes a persistent, Event-scoped
-- identity. Its legacy Season is kept as a nullable origin; `eventId` is
-- backfilled from that Season so no row loses its scope. Nothing is merged or
-- deleted, and activation gates are untouched. The pool/entry tables and the
-- SeasonMembership entry link carry no rows yet; HTTP and UI writers land in
-- later slices.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Crew" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT,
    "eventId" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lookingForPlayers" BOOLEAN NOT NULL DEFAULT false,
    "captainMembershipId" TEXT,
    "captainEventPlayerId" TEXT,
    "deputyEventPlayerId" TEXT,
    "standingTeamId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Crew_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Crew_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Crew_captainMembershipId_fkey" FOREIGN KEY ("captainMembershipId") REFERENCES "SeasonMembership" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_captainEventPlayerId_fkey" FOREIGN KEY ("captainEventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_deputyEventPlayerId_fkey" FOREIGN KEY ("deputyEventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_standingTeamId_fkey" FOREIGN KEY ("standingTeamId") REFERENCES "StandingTeam" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- Backfill Event scope from each legacy row's origin Season. The LEFT JOIN
-- keeps every row even if legacy data ever points at a missing Season.
INSERT INTO "new_Crew" (
    "captainEventPlayerId", "captainMembershipId", "createdAt", "deputyEventPlayerId",
    "eventId", "id", "lookingForPlayers", "name", "seasonId", "sortOrder",
    "standingTeamId", "status", "updatedAt"
)
SELECT NULL, "c"."captainMembershipId", "c"."createdAt", NULL, "s"."eventId", "c"."id",
       false, "c"."name", "c"."seasonId", "c"."sortOrder", "c"."standingTeamId",
       'active', "c"."updatedAt"
FROM "Crew" "c" LEFT JOIN "Season" "s" ON "s"."id" = "c"."seasonId";

DROP TABLE "Crew";
ALTER TABLE "new_Crew" RENAME TO "Crew";

CREATE UNIQUE INDEX "Crew_captainMembershipId_key" ON "Crew"("captainMembershipId");
CREATE UNIQUE INDEX "Crew_seasonId_name_key" ON "Crew"("seasonId", "name");
CREATE UNIQUE INDEX "Crew_seasonId_sortOrder_key" ON "Crew"("seasonId", "sortOrder");
CREATE INDEX "Crew_seasonId_idx" ON "Crew"("seasonId");
CREATE INDEX "Crew_eventId_idx" ON "Crew"("eventId");
CREATE INDEX "Crew_standingTeamId_idx" ON "Crew"("standingTeamId");

-- Crew pool: account-linked EventPlayers who can be drafted into a Crew.
CREATE TABLE "CrewPoolMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "crewId" TEXT NOT NULL,
    "eventPlayerId" TEXT NOT NULL,
    "addedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrewPoolMember_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CrewPoolMember_eventPlayerId_fkey" FOREIGN KEY ("eventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CrewPoolMember_crewId_eventPlayerId_key" ON "CrewPoolMember"("crewId", "eventPlayerId");
CREATE INDEX "CrewPoolMember_eventPlayerId_idx" ON "CrewPoolMember"("eventPlayerId");

-- Season Entry: a persistent Crew registered into one Season.
CREATE TABLE "SeasonEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "crewId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "displayName" TEXT,
    "goal" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SeasonEntry_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SeasonEntry_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SeasonEntry_seasonId_crewId_key" ON "SeasonEntry"("seasonId", "crewId");
CREATE INDEX "SeasonEntry_crewId_idx" ON "SeasonEntry"("crewId");

-- Confirmed roster link. Nullable and SetNull so removing an entry never
-- deletes the membership.
ALTER TABLE "SeasonMembership" ADD COLUMN "seasonEntryId" TEXT REFERENCES "SeasonEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "SeasonMembership_seasonEntryId_idx" ON "SeasonMembership"("seasonEntryId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
