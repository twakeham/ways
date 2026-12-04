-- AlterTable
ALTER TABLE "Way" ADD COLUMN     "layoutMode" TEXT NOT NULL DEFAULT 'auto';

-- Keep what followers currently see: the latest published version's layout mode, else the draft's.
UPDATE "Way" w SET "layoutMode" = COALESCE(
  (SELECT v.graph->'layout'->>'mode' FROM "Version" v WHERE v."wayId" = w.id AND v.number = w."latestVersion"),
  (SELECT d.graph->'layout'->>'mode' FROM "Draft" d WHERE d."wayId" = w.id),
  'auto');