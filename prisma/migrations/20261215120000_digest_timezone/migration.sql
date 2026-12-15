-- Issue 2309: digestTime is a browser-local wall clock, but no zone was stored
-- with it, so the cron read it on the server's clock. Capture the IANA zone
-- the time was picked in alongside it. NULL on pre-existing rows: those keep
-- the server-zone reading until the user next saves a summary time.
ALTER TABLE "NotificationPreferences" ADD COLUMN "digestTimezone" TEXT;
