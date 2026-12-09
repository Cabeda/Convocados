-- ADR 0059: a Season calendar per Event. Null keeps the manual create form.
ALTER TABLE "Event" ADD COLUMN "seasonCadence" TEXT;
-- Set once admins were warned that the Season is about to open.
ALTER TABLE "Season" ADD COLUMN "prepNotifiedAt" DATETIME;
