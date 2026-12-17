-- CreateTable
CREATE TABLE "EventBan" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EventBan_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EventBan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "EventBan_eventId_idx" ON "EventBan"("eventId");

-- CreateIndex
CREATE INDEX "EventBan_userId_idx" ON "EventBan"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "EventBan_eventId_userId_key" ON "EventBan"("eventId", "userId");
