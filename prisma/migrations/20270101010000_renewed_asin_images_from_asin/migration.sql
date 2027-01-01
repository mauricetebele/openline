-- Optional ASIN whose images should be used for a Renewed ASIN request.
-- Idempotent (safe to re-run via Neon HTTPS). Production applies this SQL
-- manually; do not rely on `prisma migrate deploy` in the Vercel build.

ALTER TABLE "renewed_asin_requests" ADD COLUMN IF NOT EXISTS "imagesFromAsin" TEXT;
