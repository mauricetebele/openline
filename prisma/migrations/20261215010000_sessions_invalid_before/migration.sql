-- Admin "Log Out All Sessions" cutoff.
ALTER TABLE "store_settings" ADD COLUMN "sessionsInvalidBefore" TIMESTAMP(3);
