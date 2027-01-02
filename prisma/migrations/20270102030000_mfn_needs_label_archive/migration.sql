-- MFN Needs Label archive: Ignore + Label Uploaded tracking status.
-- Idempotent (safe to re-run). Production applies this SQL manually;
-- do not rely on `prisma migrate deploy`.
-- Uploaded rows are archived from sellerReturnLabelUploadedAt even when
-- needsLabelArchivedStatus is still null, so no backfill is required.

ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "needsLabelArchivedStatus" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "needsLabelIgnoredAt" TIMESTAMP(3);
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "needsLabelIgnoredBy" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnTrackingStatus" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnTrackingCheckedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "mfn_returns_needsLabelArchivedStatus_idx" ON "mfn_returns"("needsLabelArchivedStatus");
CREATE INDEX IF NOT EXISTS "mfn_returns_sellerReturnLabelUploadedAt_idx" ON "mfn_returns"("sellerReturnLabelUploadedAt");
