-- AlterTable
ALTER TABLE "Review" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'change',
ADD COLUMN     "settings" JSONB;

-- AlterTable
ALTER TABLE "Way" ADD COLUMN     "lastApprovedAt" TIMESTAMP(3),
ADD COLUMN     "reviewIntervalMonths" INTEGER,
ADD COLUMN     "reviewReminderKey" TEXT,
ADD COLUMN     "reviewResponsibleId" TEXT,
ADD COLUMN     "reviewResponsibleType" TEXT NOT NULL DEFAULT 'owner';

-- Backfill: existing published Ways were last approved when their latest version was published.
UPDATE "Way" w SET "lastApprovedAt" = v."publishedAt" FROM "Version" v WHERE v."wayId" = w.id AND v.number = w."latestVersion";

