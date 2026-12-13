-- Preserve every existing link as global. No change to visitor country on ClickLog.
ALTER TABLE "AffiliateLink"
  ADD COLUMN "countryCode" VARCHAR(2),
  ADD CONSTRAINT "AffiliateLink_countryCode_format"
    CHECK ("countryCode" ~ '^[A-Z]{2}$' AND "countryCode" NOT IN ('XX', 'ZZ'));
