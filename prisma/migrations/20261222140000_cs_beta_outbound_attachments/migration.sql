-- CS Beta: queued outbound attachments for admin-approved replies.
-- Additive + idempotent. Reuses the same JSON attachment shape as cs_beta_messages.attachments.

ALTER TABLE "cs_beta_threads" ADD COLUMN IF NOT EXISTS "outboundAttachments" JSONB;
