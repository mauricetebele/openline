-- CS Beta: escalate-to-admin alerts. Additive + idempotent.

CREATE TABLE IF NOT EXISTS "cs_beta_escalations" (
  "id" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "escalatedById" TEXT NOT NULL,
  "escalatedByName" TEXT NOT NULL,
  "escalatedByEmail" TEXT NOT NULL,
  "archivedAt" TIMESTAMP(3),
  "archivedById" TEXT,
  "archivedByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "cs_beta_escalations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "cs_beta_escalations_archivedAt_createdAt_idx"
  ON "cs_beta_escalations"("archivedAt", "createdAt");

CREATE INDEX IF NOT EXISTS "cs_beta_escalations_threadId_archivedAt_idx"
  ON "cs_beta_escalations"("threadId", "archivedAt");

DO $$ BEGIN
  ALTER TABLE "cs_beta_escalations"
    ADD CONSTRAINT "cs_beta_escalations_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "cs_beta_threads"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  ALTER TABLE "cs_beta_escalations"
    ADD CONSTRAINT "cs_beta_escalations_escalatedById_fkey"
    FOREIGN KEY ("escalatedById") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null; END $$;
