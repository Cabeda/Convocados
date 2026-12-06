-- A standing team lives between seasons (#1481): members key on User and a Crew
-- gains a nullable pointer. Nothing is backfilled.

CREATE TABLE "StandingTeam" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "StandingTeamMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "standingTeamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "captain" BOOLEAN NOT NULL DEFAULT false,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StandingTeamMember_standingTeamId_fkey" FOREIGN KEY ("standingTeamId") REFERENCES "StandingTeam" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StandingTeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "StandingTeamMember_userId_idx" ON "StandingTeamMember"("userId");
CREATE UNIQUE INDEX "StandingTeamMember_standingTeamId_userId_key" ON "StandingTeamMember"("standingTeamId", "userId");

ALTER TABLE "Crew" ADD COLUMN "standingTeamId" TEXT REFERENCES "StandingTeam"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Crew_standingTeamId_idx" ON "Crew"("standingTeamId");
