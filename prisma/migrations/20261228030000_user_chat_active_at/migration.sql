-- Chat-open presence for server-side Web Push suppression.
-- Distinct from users.lastSeenAt (general app presence).
-- Idempotent so this can be applied safely to production Neon.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "chatActiveAt" TIMESTAMP(3);
