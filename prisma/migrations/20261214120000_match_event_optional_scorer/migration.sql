-- A goal can be unattributed (team score, no scorer): scorerName becomes nullable.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_MatchEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "gameHistoryId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'goal',
    "team" TEXT NOT NULL DEFAULT 'unknown',
    "minute" INTEGER,
    "count" INTEGER NOT NULL DEFAULT 1,
    "ownGoal" BOOLEAN NOT NULL DEFAULT false,
    "penalty" BOOLEAN NOT NULL DEFAULT false,
    "scorerEventPlayerId" TEXT,
    "scorerName" TEXT,
    "assistEventPlayerId" TEXT,
    "assistName" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MatchEvent_gameHistoryId_fkey" FOREIGN KEY ("gameHistoryId") REFERENCES "GameHistory" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_MatchEvent" ("id", "gameHistoryId", "type", "team", "minute", "count", "ownGoal", "penalty", "scorerEventPlayerId", "scorerName", "assistEventPlayerId", "assistName", "createdById", "createdAt") SELECT "id", "gameHistoryId", "type", "team", "minute", "count", "ownGoal", "penalty", "scorerEventPlayerId", "scorerName", "assistEventPlayerId", "assistName", "createdById", "createdAt" FROM "MatchEvent";
DROP TABLE "MatchEvent";
ALTER TABLE "new_MatchEvent" RENAME TO "MatchEvent";
CREATE INDEX "MatchEvent_gameHistoryId_idx" ON "MatchEvent"("gameHistoryId");
CREATE INDEX "MatchEvent_scorerEventPlayerId_idx" ON "MatchEvent"("scorerEventPlayerId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
