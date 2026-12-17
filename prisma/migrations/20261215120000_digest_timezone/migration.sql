-- ADR 0018: a summary time picked in the browser is a wall-clock reading in the
-- browser's IANA zone, so the cron has to know that zone to deliver it on time.
-- Nullable: legacy rows keep the previous server-local reading until the user
-- next saves a summary time.
ALTER TABLE "NotificationPreferences" ADD COLUMN "digestTimezone" TEXT;
