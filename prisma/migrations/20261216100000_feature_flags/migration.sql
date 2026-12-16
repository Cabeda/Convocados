-- CreateTable
CREATE TABLE "FeatureFlag" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedBy" TEXT,
    "updatedAt" DATETIME NOT NULL
);

-- Preserve the production flag that was enabled through fly.toml before
-- flags moved into the database. Admins can toggle it at /admin/features.
INSERT INTO "FeatureFlag" ("name", "enabled", "updatedBy", "updatedAt")
VALUES ('playerHome', true, NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000);
