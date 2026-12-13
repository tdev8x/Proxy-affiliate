-- DropForeignKey
ALTER TABLE "DailyStat" DROP CONSTRAINT "DailyStat_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "DailyStat" DROP CONSTRAINT "DailyStat_linkId_fkey";

-- AlterTable
ALTER TABLE "DailyStat" ALTER COLUMN "campaignId" DROP NOT NULL,
ALTER COLUMN "linkId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "DailyStat" ADD CONSTRAINT "DailyStat_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyStat" ADD CONSTRAINT "DailyStat_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "AffiliateLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;
