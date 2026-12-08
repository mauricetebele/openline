-- Auto-refresh config for the "ShipStation Refresh" NORI action. Additive, defaulted.
ALTER TABLE "store_settings" ADD COLUMN "noriAutoRefreshEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "store_settings" ADD COLUMN "noriAutoRefreshIntervalMin" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "store_settings" ADD COLUMN "noriAutoRefreshLastRunAt" TIMESTAMP(3);
