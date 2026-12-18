-- Durable idempotency for goal replay: the in-process cache lives five minutes
-- and dies on restart, while the watch can replay an offline goal much later.
ALTER TABLE "MatchEvent" ADD COLUMN "clientKey" TEXT;

-- Null keys stay distinct in SQLite, so rows created without a key are unaffected.
CREATE UNIQUE INDEX "MatchEvent_createdById_gameHistoryId_clientKey_key" ON "MatchEvent"("createdById", "gameHistoryId", "clientKey");
