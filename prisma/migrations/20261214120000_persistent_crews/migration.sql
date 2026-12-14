-- Persistent Crews (#2385, slice 1 of #2339): a Crew becomes a persistent,
-- Event-scoped identity that outlives any one Season.
--
-- - Crew gains its Event scope, a lifecycle status and a looking-for-players
--   flag; its Season becomes the nullable legacy origin Season. Existing
--   rows keep their Season and gain the Event of that Season. No identity
--   merge runs here: crews that reuse a normalized name across Seasons of
--   one Event (cancelled Seasons excluded) collapse only in the later
--   migration run, previewed by previewCrewIdentity
--   (src/lib/persistentCrews.ts).
-- - CrewPoolMember is the between-Season candidate list: an M2M between
--   Crews and account-linked EventPlayers (the account link itself is
--   application code — SQLite cannot condition the FK on it).
-- - SeasonEntry registers a persistent Crew into one Season; its confirmed
--   roster hangs off SeasonMembership.seasonEntryId. Nothing is backfilled:
--   legacy Season Crews keep working exactly as before, and activation
--   gates are unchanged.

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Crew" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT,
    "seasonId" TEXT,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lookingForPlayers" BOOLEAN NOT NULL DEFAULT false,
    "captainEventPlayerId" TEXT,
    "deputyEventPlayerId" TEXT,
    "captainMembershipId" TEXT,
    "standingTeamId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Crew_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Crew_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Crew_captainEventPlayerId_fkey" FOREIGN KEY ("captainEventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_deputyEventPlayerId_fkey" FOREIGN KEY ("deputyEventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_captainMembershipId_fkey" FOREIGN KEY ("captainMembershipId") REFERENCES "SeasonMembership" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Crew_standingTeamId_fkey" FOREIGN KEY ("standingTeamId") REFERENCES "StandingTeam" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Crew" ("id", "seasonId", "name", "sortOrder", "captainMembershipId", "standingTeamId", "createdAt", "updatedAt") SELECT "id", "seasonId", "name", "sortOrder", "captainMembershipId", "standingTeamId", "createdAt", "updatedAt" FROM "Crew";
DROP TABLE "Crew";
ALTER TABLE "new_Crew" RENAME TO "Crew";
CREATE UNIQUE INDEX "Crew_captainMembershipId_key" ON "Crew"("captainMembershipId");
CREATE INDEX "Crew_seasonId_idx" ON "Crew"("seasonId");
CREATE UNIQUE INDEX "Crew_seasonId_name_key" ON "Crew"("seasonId", "name");
CREATE UNIQUE INDEX "Crew_seasonId_sortOrder_key" ON "Crew"("seasonId", "sortOrder");
CREATE INDEX "Crew_eventId_idx" ON "Crew"("eventId");
CREATE INDEX "Crew_captainEventPlayerId_idx" ON "Crew"("captainEventPlayerId");
CREATE INDEX "Crew_deputyEventPlayerId_idx" ON "Crew"("deputyEventPlayerId");
CREATE INDEX "Crew_standingTeamId_idx" ON "Crew"("standingTeamId");
-- Every legacy Crew takes the Event of its origin Season as its scope.
UPDATE "Crew" SET "eventId" = (SELECT "eventId" FROM "Season" WHERE "Season"."id" = "Crew"."seasonId") WHERE "seasonId" IS NOT NULL;

CREATE TABLE "SeasonEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "crewId" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "displayName" TEXT,
    "goal" TEXT,
    "submittedAt" DATETIME,
    "approvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SeasonEntry_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "Season" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SeasonEntry_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "SeasonEntry_seasonId_crewId_key" ON "SeasonEntry"("seasonId", "crewId");
CREATE INDEX "SeasonEntry_seasonId_state_idx" ON "SeasonEntry"("seasonId", "state");
CREATE INDEX "SeasonEntry_crewId_idx" ON "SeasonEntry"("crewId");

CREATE TABLE "CrewPoolMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "crewId" TEXT NOT NULL,
    "eventPlayerId" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CrewPoolMember_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CrewPoolMember_eventPlayerId_fkey" FOREIGN KEY ("eventPlayerId") REFERENCES "EventPlayer" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CrewPoolMember_crewId_eventPlayerId_key" ON "CrewPoolMember"("crewId", "eventPlayerId");
CREATE INDEX "CrewPoolMember_eventPlayerId_idx" ON "CrewPoolMember"("eventPlayerId");

ALTER TABLE "SeasonMembership" ADD COLUMN "seasonEntryId" TEXT REFERENCES "SeasonEntry" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "SeasonMembership_seasonEntryId_idx" ON "SeasonMembership"("seasonEntryId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
