-- CreateTable
CREATE TABLE "KnowPlayerVote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "candidateName" TEXT NOT NULL,
    "anchorName" TEXT NOT NULL,
    "anchorMu" REAL NOT NULL,
    "anchorSigma" REAL NOT NULL,
    "voterUserId" TEXT NOT NULL,
    "voterName" TEXT NOT NULL,
    "choice" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KnowPlayerVote_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "KnowPlayerVote_eventId_candidateName_idx" ON "KnowPlayerVote"("eventId", "candidateName");

-- CreateIndex
CREATE UNIQUE INDEX "KnowPlayerVote_eventId_candidateName_anchorName_voterUserId_key" ON "KnowPlayerVote"("eventId", "candidateName", "anchorName", "voterUserId");
