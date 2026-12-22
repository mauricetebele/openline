-- Customer Service BETA: Maximus buyer-message threads, drafts, admin feedback,
-- send attempts, and optional guidelines. Additive + idempotent.

DO $$ BEGIN
  CREATE TYPE "CsBetaThreadStatus" AS ENUM ('NEEDS_REVIEW', 'APPROVED', 'SENT', 'REJECTED', 'SEND_FAILED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE "CsBetaMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE "CsBetaFeedbackDecision" AS ENUM ('APPROVE_AS_IS', 'EDIT_AND_APPROVE', 'REJECT');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE "CsBetaGuidelineStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE "CsBetaSendAttemptStatus" AS ENUM ('SENT', 'FAILED', 'BLOCKED');
EXCEPTION WHEN duplicate_object THEN null; END $$;

CREATE TABLE IF NOT EXISTS "cs_beta_threads" (
  "id" TEXT NOT NULL,
  "threadKey" TEXT NOT NULL,
  "amazonOrderId" TEXT,
  "buyerAlias" TEXT NOT NULL,
  "buyerName" TEXT,
  "replyToAddress" TEXT NOT NULL,
  "gmailThreadId" TEXT,
  "subject" TEXT,
  "status" "CsBetaThreadStatus" NOT NULL DEFAULT 'NEEDS_REVIEW',
  "summary" TEXT,
  "proposedResponse" TEXT,
  "confidence" INTEGER,
  "confidenceReason" TEXT,
  "approvedResponse" TEXT,
  "isSample" BOOLEAN NOT NULL DEFAULT false,
  "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_threads_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "cs_beta_threads_threadKey_key" ON "cs_beta_threads"("threadKey");
CREATE INDEX IF NOT EXISTS "cs_beta_threads_status_lastMessageAt_idx" ON "cs_beta_threads"("status", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "cs_beta_threads_amazonOrderId_idx" ON "cs_beta_threads"("amazonOrderId");
CREATE INDEX IF NOT EXISTS "cs_beta_threads_buyerAlias_idx" ON "cs_beta_threads"("buyerAlias");
CREATE INDEX IF NOT EXISTS "cs_beta_threads_isSample_idx" ON "cs_beta_threads"("isSample");

CREATE TABLE IF NOT EXISTS "cs_beta_messages" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "gmailMessageId" TEXT NOT NULL,
  "gmailThreadId" TEXT,
  "rfcMessageId" TEXT,
  "direction" "CsBetaMessageDirection" NOT NULL DEFAULT 'INBOUND',
  "sender" TEXT NOT NULL,
  "replyTo" TEXT,
  "subject" TEXT,
  "bodyText" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL,
  "attachments" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_messages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "cs_beta_messages_gmailMessageId_key" ON "cs_beta_messages"("gmailMessageId");
CREATE INDEX IF NOT EXISTS "cs_beta_messages_threadId_receivedAt_idx" ON "cs_beta_messages"("threadId", "receivedAt");

CREATE TABLE IF NOT EXISTS "cs_beta_drafts" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "proposedResponse" TEXT NOT NULL,
  "confidence" INTEGER NOT NULL,
  "confidenceReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_drafts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "cs_beta_drafts_threadId_createdAt_idx" ON "cs_beta_drafts"("threadId", "createdAt");

CREATE TABLE IF NOT EXISTS "cs_beta_feedback" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "draftId" TEXT,
  "decision" "CsBetaFeedbackDecision" NOT NULL,
  "editedResponse" TEXT,
  "reason" TEXT NOT NULL,
  "reviewerId" TEXT NOT NULL,
  "reviewerName" TEXT NOT NULL,
  "reviewerEmail" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_feedback_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "cs_beta_feedback_threadId_createdAt_idx" ON "cs_beta_feedback"("threadId", "createdAt");
CREATE INDEX IF NOT EXISTS "cs_beta_feedback_createdAt_idx" ON "cs_beta_feedback"("createdAt");

CREATE TABLE IF NOT EXISTS "cs_beta_send_attempts" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "status" "CsBetaSendAttemptStatus" NOT NULL,
  "error" TEXT,
  "gmailMessageId" TEXT,
  "reportedBy" TEXT NOT NULL,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_send_attempts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "cs_beta_send_attempts_threadId_sentAt_idx" ON "cs_beta_send_attempts"("threadId", "sentAt");

CREATE TABLE IF NOT EXISTS "cs_beta_guidelines" (
  "id" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" "CsBetaGuidelineStatus" NOT NULL DEFAULT 'PROPOSED',
  "proposedBy" TEXT NOT NULL,
  "reviewedById" TEXT,
  "reviewedByName" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cs_beta_guidelines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "cs_beta_guidelines_status_createdAt_idx" ON "cs_beta_guidelines"("status", "createdAt");

DO $$ BEGIN
  ALTER TABLE "cs_beta_messages"
    ADD CONSTRAINT "cs_beta_messages_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "cs_beta_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_drafts"
    ADD CONSTRAINT "cs_beta_drafts_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "cs_beta_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_feedback"
    ADD CONSTRAINT "cs_beta_feedback_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "cs_beta_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_feedback"
    ADD CONSTRAINT "cs_beta_feedback_reviewerId_fkey"
    FOREIGN KEY ("reviewerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_send_attempts"
    ADD CONSTRAINT "cs_beta_send_attempts_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "cs_beta_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_guidelines"
    ADD CONSTRAINT "cs_beta_guidelines_reviewedById_fkey"
    FOREIGN KEY ("reviewedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;
