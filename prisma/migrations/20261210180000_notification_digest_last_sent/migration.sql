-- ADR 0018: the daily digest must fire once per day, not on every 5-minute
-- maintenance tick inside its ±30-minute window.
ALTER TABLE "NotificationPreferences" ADD COLUMN "digestLastSentAt" DATETIME;
