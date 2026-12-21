-- Auto Process (scheduled auto-labeling). Additive + idempotent: safe to re-run.

-- Per-order Auto Process outcome (lightning bolt / "Skipped - requires manual processing").
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "autoProcessStatus" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "autoProcessedAt" TIMESTAMP(3);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "autoProcessSkipReason" TEXT;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "autoProcessAppliedPresetId" TEXT;

-- Singleton settings + run lock + last run summary. Master switch defaults OFF.
CREATE TABLE IF NOT EXISTS "auto_process_settings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lockToken" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lastRunStartedAt" TIMESTAMP(3),
    "lastRunFinishedAt" TIMESTAMP(3),
    "lastRunStatus" TEXT,
    "lastRunError" TEXT,
    "lastRunSummary" JSONB,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "auto_process_settings_pkey" PRIMARY KEY ("id")
);
-- Columns added after the table shape above was first drafted — ADD COLUMN IF
-- NOT EXISTS keeps this safe whether or not the table already existed.
ALTER TABLE "auto_process_settings" ADD COLUMN IF NOT EXISTS "enabledAt" TIMESTAMP(3);
ALTER TABLE "auto_process_settings" ADD COLUMN IF NOT EXISTS "autoOffAt" TIMESTAMP(3);

-- Per package preset Auto Process rules.
CREATE TABLE IF NOT EXISTS "auto_process_preset_configs" (
    "id" TEXT NOT NULL,
    "packagePresetId" TEXT NOT NULL,
    "included" BOOLEAN NOT NULL DEFAULT false,
    "maxRate" DECIMAL(12,2),
    "allowedServices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "auto_process_preset_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "auto_process_preset_configs_packagePresetId_key"
    ON "auto_process_preset_configs"("packagePresetId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'auto_process_preset_configs_packagePresetId_fkey'
    ) THEN
        ALTER TABLE "auto_process_preset_configs"
            ADD CONSTRAINT "auto_process_preset_configs_packagePresetId_fkey"
            FOREIGN KEY ("packagePresetId") REFERENCES "package_presets"("id")
            ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
