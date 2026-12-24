-- CS Beta: admin-requested Maximus rewrite of a proposed response.
-- Additive + idempotent. All new columns are nullable so existing rows stay valid.

ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "rewriteStatus" TEXT;
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "rewriteInstructions" TEXT;
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "rewriteRequestedAt" TIMESTAMP(3);
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "rewriteRequestedBy" TEXT;
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "rewriteError" TEXT;
