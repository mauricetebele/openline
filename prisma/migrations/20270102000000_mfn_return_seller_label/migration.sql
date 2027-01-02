-- Seller-generated UPS return labels for MFN Needs Label.
-- Idempotent (safe to re-run). Production applies this SQL manually;
-- do not rely on `prisma migrate deploy`.

ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnLabelId" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnTracking" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnCarrier" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnLabelGeneratedAt" TIMESTAMP(3);
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnLabelUploadedAt" TIMESTAMP(3);
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnLabelNoriRequestId" TEXT;
ALTER TABLE "mfn_returns" ADD COLUMN IF NOT EXISTS "sellerReturnLabelUploadNote" TEXT;

CREATE INDEX IF NOT EXISTS "mfn_returns_sellerReturnLabelId_idx" ON "mfn_returns"("sellerReturnLabelId");
CREATE INDEX IF NOT EXISTS "mfn_returns_sellerReturnLabelNoriRequestId_idx" ON "mfn_returns"("sellerReturnLabelNoriRequestId");
