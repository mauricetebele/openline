-- Renewed ASIN Requests + blank UPC bank.
-- Idempotent (safe to re-run via Neon HTTPS). Production applies this SQL
-- manually; do not rely on `prisma migrate deploy` in the Vercel build.

CREATE TABLE IF NOT EXISTS "renewed_asin_requests" (
  "id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "referenceAsin" TEXT NOT NULL,
  "referenceTitle" TEXT NOT NULL DEFAULT '',
  "differences" JSONB NOT NULL DEFAULT '[]',
  "notes" TEXT,
  "newTitle" TEXT,
  "proposedTitle" TEXT,
  "assignedUpc" TEXT,
  "newAsin" TEXT,
  "amazonCaseId" TEXT,
  "extra" JSONB,
  "createdById" TEXT,
  "createdByLabel" TEXT,
  "updatedById" TEXT,
  "updatedByLabel" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "renewed_asin_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "renewed_asin_requests_status_idx" ON "renewed_asin_requests"("status");
CREATE INDEX IF NOT EXISTS "renewed_asin_requests_createdAt_idx" ON "renewed_asin_requests"("createdAt");
CREATE INDEX IF NOT EXISTS "renewed_asin_requests_referenceAsin_idx" ON "renewed_asin_requests"("referenceAsin");

CREATE TABLE IF NOT EXISTS "blank_upcs" (
  "id" TEXT NOT NULL,
  "upc" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'available',
  "requestId" TEXT,
  "assignedAt" TIMESTAMP(3),
  "usedAt" TIMESTAMP(3),
  "voidedAt" TIMESTAMP(3),
  "voidReason" TEXT,
  "importedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "blank_upcs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "blank_upcs_upc_key" ON "blank_upcs"("upc");
CREATE UNIQUE INDEX IF NOT EXISTS "blank_upcs_requestId_key" ON "blank_upcs"("requestId");
CREATE INDEX IF NOT EXISTS "blank_upcs_status_idx" ON "blank_upcs"("status");
CREATE INDEX IF NOT EXISTS "blank_upcs_createdAt_idx" ON "blank_upcs"("createdAt");

CREATE TABLE IF NOT EXISTS "renewed_asin_request_events" (
  "id" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "actorType" TEXT NOT NULL,
  "actorId" TEXT,
  "actorLabel" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "detail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "renewed_asin_request_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "renewed_asin_request_events_requestId_createdAt_idx"
  ON "renewed_asin_request_events"("requestId", "createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'blank_upcs_requestId_fkey'
  ) THEN
    ALTER TABLE "blank_upcs"
      ADD CONSTRAINT "blank_upcs_requestId_fkey"
      FOREIGN KEY ("requestId") REFERENCES "renewed_asin_requests"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'renewed_asin_request_events_requestId_fkey'
  ) THEN
    ALTER TABLE "renewed_asin_request_events"
      ADD CONSTRAINT "renewed_asin_request_events_requestId_fkey"
      FOREIGN KEY ("requestId") REFERENCES "renewed_asin_requests"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
