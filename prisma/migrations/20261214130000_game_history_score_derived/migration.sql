-- Track whether a game's score was last written by goal derivation, so removing
-- the last goal resets only a derived score and never a coincident manual one.
ALTER TABLE "GameHistory" ADD COLUMN "scoreDerivedFromGoals" BOOLEAN NOT NULL DEFAULT false;
