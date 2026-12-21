-- Auto Process run history: one row per cycle, with the per-order decision
-- trail, linked to the label batch it started (marks it "Auto Processed").
-- Additive + idempotent: safe to re-run. Does not touch existing tables'
-- columns; label_batches is only referenced by a nullable FK.

CREATE TABLE IF NOT EXISTS "auto_process_runs" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "error" TEXT,
    "summary" JSONB,
    "decisions" JSONB,
    "labelBatchId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "auto_process_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "auto_process_runs_labelBatchId_key"
    ON "auto_process_runs"("labelBatchId");

CREATE INDEX IF NOT EXISTS "auto_process_runs_startedAt_idx"
    ON "auto_process_runs"("startedAt");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'auto_process_runs_labelBatchId_fkey'
    ) THEN
        ALTER TABLE "auto_process_runs"
            ADD CONSTRAINT "auto_process_runs_labelBatchId_fkey"
            FOREIGN KEY ("labelBatchId") REFERENCES "label_batches"("id")
            ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
END $$;
