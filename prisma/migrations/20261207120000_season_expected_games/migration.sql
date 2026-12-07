-- Season.expectedGames (ADR 0058): the number of games a Season is expected to
-- hold, worked out from the Event's recurrence rule over the Season window. It
-- sets the Season's Tier cut-offs and is stored so they do not move mid-Season.
-- Nullable: Seasons that predate this column compute it on first read.
ALTER TABLE "Season" ADD COLUMN "expectedGames" INTEGER;
