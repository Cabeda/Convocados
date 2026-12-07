-- Device-scoped push subscriptions (#1638): a PushSubscription belongs to
-- exactly one owner — a signed-in `userId` or a signed-out visitor's
-- `deviceId` from the HMAC-signed cookie. SQLite cannot relax NOT NULL or add
-- a CHECK in place, so the table is redefined in the same shape Prisma reads.

PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_PushSubscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT,
    "deviceId" TEXT,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PushSubscription_owner_xor" CHECK (
        ("userId" IS NOT NULL AND "deviceId" IS NULL)
        OR ("userId" IS NULL AND "deviceId" IS NOT NULL)
    )
);

INSERT INTO "new_PushSubscription" ("id", "userId", "deviceId", "endpoint", "p256dh", "auth", "locale", "createdAt")
SELECT "id", "userId", NULL, "endpoint", "p256dh", "auth", "locale", "createdAt"
FROM "PushSubscription";

DROP TABLE "PushSubscription";
ALTER TABLE "new_PushSubscription" RENAME TO "PushSubscription";

CREATE UNIQUE INDEX "PushSubscription_userId_endpoint_key" ON "PushSubscription"("userId", "endpoint");
CREATE UNIQUE INDEX "PushSubscription_deviceId_endpoint_key" ON "PushSubscription"("deviceId", "endpoint");
CREATE INDEX "PushSubscription_deviceId_idx" ON "PushSubscription"("deviceId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
