-- CreateEnum
CREATE TYPE "ProviderType" AS ENUM ('SHOPEE', 'LAZADA', 'TIKTOK_SHOP', 'OTHER');

-- CreateEnum
CREATE TYPE "ClickStage" AS ENUM ('REQUEST', 'LANDING_VIEW', 'REDIRECT');

-- CreateEnum
CREATE TYPE "RejectReason" AS ENUM ('NONE', 'BOT_UA', 'BOT_HEADERS', 'RATE_LIMIT', 'NO_CAMPAIGN', 'OUT_OF_WINDOW', 'INVALID_TOKEN', 'NO_LINK_AVAILABLE');

-- CreateEnum
CREATE TYPE "AdminRole" AS ENUM ('OWNER', 'OPERATOR');

-- CreateTable
CREATE TABLE "AdminUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL DEFAULT 'OPERATOR',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    "fallbackUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AffiliateLink" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "destinationUrl" TEXT NOT NULL,
    "urlHash" TEXT NOT NULL,
    "provider" "ProviderType" NOT NULL DEFAULT 'OTHER',
    "weight" INTEGER NOT NULL DEFAULT 100,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AffiliateLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitorSession" (
    "id" TEXT NOT NULL,
    "visitorKey" TEXT NOT NULL,
    "recentLinkIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clickCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "VisitorSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClickLog" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT,
    "linkId" TEXT,
    "visitorSessionId" TEXT,
    "stage" "ClickStage" NOT NULL DEFAULT 'REQUEST',
    "isValid" BOOLEAN NOT NULL DEFAULT true,
    "rejectReason" "RejectReason" NOT NULL DEFAULT 'NONE',
    "ipHash" TEXT NOT NULL,
    "userAgentHash" TEXT,
    "countryCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClickLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyStat" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "campaignId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "validClicks" INTEGER NOT NULL DEFAULT 0,
    "spamClicks" INTEGER NOT NULL DEFAULT 0,
    "rateLimited" INTEGER NOT NULL DEFAULT 0,
    "outOfWindow" INTEGER NOT NULL DEFAULT 0,
    "uniqueVisitors" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DailyStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminUser_email_key" ON "AdminUser"("email");

-- CreateIndex
CREATE INDEX "AdminUser_isActive_idx" ON "AdminUser"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_slug_key" ON "Campaign"("slug");

-- CreateIndex
CREATE INDEX "Campaign_isActive_startAt_endAt_idx" ON "Campaign"("isActive", "startAt", "endAt");

-- CreateIndex
CREATE INDEX "AffiliateLink_campaignId_isActive_archivedAt_idx" ON "AffiliateLink"("campaignId", "isActive", "archivedAt");

-- CreateIndex
CREATE INDEX "AffiliateLink_campaignId_weight_idx" ON "AffiliateLink"("campaignId", "weight");

-- CreateIndex
CREATE UNIQUE INDEX "AffiliateLink_campaignId_urlHash_key" ON "AffiliateLink"("campaignId", "urlHash");

-- CreateIndex
CREATE UNIQUE INDEX "VisitorSession_visitorKey_key" ON "VisitorSession"("visitorKey");

-- CreateIndex
CREATE INDEX "VisitorSession_lastSeenAt_idx" ON "VisitorSession"("lastSeenAt");

-- CreateIndex
CREATE INDEX "ClickLog_createdAt_idx" ON "ClickLog"("createdAt");

-- CreateIndex
CREATE INDEX "ClickLog_isValid_createdAt_idx" ON "ClickLog"("isValid", "createdAt");

-- CreateIndex
CREATE INDEX "ClickLog_linkId_createdAt_idx" ON "ClickLog"("linkId", "createdAt");

-- CreateIndex
CREATE INDEX "ClickLog_campaignId_stage_createdAt_idx" ON "ClickLog"("campaignId", "stage", "createdAt");

-- CreateIndex
CREATE INDEX "ClickLog_visitorSessionId_createdAt_idx" ON "ClickLog"("visitorSessionId", "createdAt");

-- CreateIndex
CREATE INDEX "DailyStat_campaignId_day_idx" ON "DailyStat"("campaignId", "day");

-- CreateIndex
CREATE INDEX "DailyStat_day_idx" ON "DailyStat"("day");

-- CreateIndex
CREATE UNIQUE INDEX "DailyStat_day_linkId_key" ON "DailyStat"("day", "linkId");

-- AddForeignKey
ALTER TABLE "AffiliateLink" ADD CONSTRAINT "AffiliateLink_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickLog" ADD CONSTRAINT "ClickLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickLog" ADD CONSTRAINT "ClickLog_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "AffiliateLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClickLog" ADD CONSTRAINT "ClickLog_visitorSessionId_fkey" FOREIGN KEY ("visitorSessionId") REFERENCES "VisitorSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyStat" ADD CONSTRAINT "DailyStat_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyStat" ADD CONSTRAINT "DailyStat_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "AffiliateLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
