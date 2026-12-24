-- CS Beta: optional language + English preview of Maximus proposed responses.
-- Additive + idempotent. New columns are nullable so existing rows stay valid.
-- The outgoing buyer reply still uses proposedResponse / approvedResponse.

ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "proposedResponseLanguage" TEXT;
ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "proposedResponseEnglish" TEXT;
