-- AlterTable
ALTER TABLE "PlayerRating" ADD COLUMN "needsRerank" BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE "PlayerRating" ADD COLUMN "rerankPriorMu" REAL;
ALTER TABLE "PlayerRating" ADD COLUMN "rerankPriorSigma" REAL;
