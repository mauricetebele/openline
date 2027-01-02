-- Case message draft and approved Amazon Renewed outreach for Renewed ASIN requests.
-- Idempotent (safe to re-run via Neon HTTPS). Production applies this SQL
-- manually; do not rely on `prisma migrate deploy` in the Vercel build.

ALTER TABLE "renewed_asin_requests" ADD COLUMN IF NOT EXISTS "caseMessageDraft" TEXT;
ALTER TABLE "renewed_asin_requests" ADD COLUMN IF NOT EXISTS "caseMessageApproved" TEXT;
ALTER TABLE "renewed_asin_requests" ADD COLUMN IF NOT EXISTS "caseMessageApprovedAt" TIMESTAMP(3);
ALTER TABLE "renewed_asin_requests" ADD COLUMN IF NOT EXISTS "caseMessageApprovedBy" TEXT;
