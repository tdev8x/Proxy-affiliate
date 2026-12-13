-- CreateEnum
CREATE TYPE "LinkRole" AS ENUM ('HUB', 'DEAL');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RejectReason" ADD VALUE 'ALREADY_CLAIMED';
ALTER TYPE "RejectReason" ADD VALUE 'SAFE_MODE';
ALTER TYPE "RejectReason" ADD VALUE 'IP_FLOOD';
ALTER TYPE "RejectReason" ADD VALUE 'GEO_BLOCK';

-- AlterTable
ALTER TABLE "AffiliateLink" ADD COLUMN     "role" "LinkRole" NOT NULL DEFAULT 'DEAL',
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "preferredTags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ClickLog" ADD COLUMN     "linkRole" "LinkRole",
ADD COLUMN     "platform" "ProviderType";

-- CreateTable
CREATE TABLE "PlatformProfile" (
    "provider" "ProviderType" NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "trafficWeight" INTEGER NOT NULL DEFAULT 100,
    "utmTemplate" TEXT,
    "brandColor" VARCHAR(32),
    "interstitialCopy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformProfile_pkey" PRIMARY KEY ("provider")
);

-- CreateTable
CREATE TABLE "SystemSetting" (
    "key" VARCHAR(64) NOT NULL,
    "valueJson" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AdminAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" VARCHAR(32),
    "actorEmail" VARCHAR(160) NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "entityType" VARCHAR(32) NOT NULL,
    "entityId" VARCHAR(32),
    "beforeJson" JSONB,
    "afterJson" JSONB,
    "ipAddress" VARCHAR(64),
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicChangelog" (
    "id" TEXT NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "sanitizedAt" TIMESTAMP(3),
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicChangelog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AdminAuditLog_entityType_entityId_idx" ON "AdminAuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "PublicChangelog_isPublished_createdAt_idx" ON "PublicChangelog"("isPublished", "createdAt");

-- CreateIndex
CREATE INDEX "AffiliateLink_campaignId_role_isActive_idx" ON "AffiliateLink"("campaignId", "role", "isActive");

-- AddForeignKey
ALTER TABLE "SystemSetting" ADD CONSTRAINT "SystemSetting_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;
