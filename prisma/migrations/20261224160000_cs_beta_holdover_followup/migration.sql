-- CS Beta: holdover auto-reply settings, custom holiday windows, outbound
-- message kind (HOLDOVER / FOLLOW_UP), and per-thread holdover de-duplication.
-- Additive + idempotent.

ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "lastHoldoverWindowKey" TEXT;
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "lastHoldoverSentAt" TIMESTAMP(3);

ALTER TABLE "cs_beta_messages" ADD COLUMN IF NOT EXISTS "kind" TEXT;

CREATE TABLE IF NOT EXISTS "cs_beta_holdover_settings" (
  "id" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "startMode" TEXT NOT NULL DEFAULT 'SUNSET',
  "sunsetOffsetMinutes" INTEGER NOT NULL DEFAULT 120,
  "timezone" TEXT NOT NULL DEFAULT 'America/New_York',
  "latitude" DOUBLE PRECISION NOT NULL DEFAULT 40.7128,
  "longitude" DOUBLE PRECISION NOT NULL DEFAULT -74.0060,
  "startDayOfWeek" INTEGER NOT NULL DEFAULT 5,
  "startTime" TEXT NOT NULL DEFAULT '16:00',
  "endDayOfWeek" INTEGER NOT NULL DEFAULT 0,
  "endTime" TEXT NOT NULL DEFAULT '23:59',
  "messageTemplate" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "cs_beta_holdover_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "cs_beta_holdover_custom_windows" (
  "id" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "startsAt" TIMESTAMP(3) NOT NULL,
  "endsAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "cs_beta_holdover_custom_windows_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "cs_beta_holdover_custom_windows_startsAt_endsAt_idx"
  ON "cs_beta_holdover_custom_windows"("startsAt", "endsAt");
