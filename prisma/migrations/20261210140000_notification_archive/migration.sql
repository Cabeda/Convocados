-- InAppNotification.archivedAt: clearing the inbox moves rows here instead of
-- deleting them, so they stay reachable from the archived view. Nullable:
-- every pre-existing row is in the inbox.
ALTER TABLE "InAppNotification" ADD COLUMN "archivedAt" DATETIME;
CREATE INDEX "InAppNotification_userId_archivedAt_idx" ON "InAppNotification"("userId", "archivedAt");
