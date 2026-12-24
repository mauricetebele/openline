-- FBA (AFN) report-based sync: cursor, staging and shipment-date tables, plus
-- two indexes on orders. Generated from
--   prisma migrate diff --from-schema-datamodel <origin/main schema>
--                       --to-schema-datamodel prisma/schema.prisma --script
-- and made idempotent (IF NOT EXISTS) so it is safe to re-run.
--
-- How to apply: run each statement on its own (they are independent and
-- separated by the semicolon character, no transaction wrapper, no DO blocks), one call per
-- statement over Neon's HTTPS driver, or `psql -f` (autocommit).
-- Apply BEFORE deploying the code that uses these tables.
--
-- The two orders indexes are plain CREATE INDEX (not CONCURRENTLY): orders has
-- ~43k rows, so the build takes a short write lock (expected: about a second).
-- Run them at a quiet moment.
--
-- Rollback (only if the feature is abandoned, drops sync state but no order
-- data): drop tables amazon_sync_cursors, afn_report_rows, afn_shipment_dates
-- and indexes orders_acct_channel_lastupd, orders_channel_status_shipped.
-- (No semicolons appear in these comments on purpose: the file must split
-- safely on that character.)

CREATE TABLE IF NOT EXISTS "amazon_sync_cursors" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "stream" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3),
    "requestStart" TIMESTAMP(3),
    "phase" TEXT NOT NULL DEFAULT 'IDLE',
    "reportId" TEXT,
    "reportDocumentId" TEXT,
    "reportRequestedAt" TIMESTAMP(3),
    "requestAttempts" INTEGER NOT NULL DEFAULT 0,
    "rowOffset" INTEGER NOT NULL DEFAULT 0,
    "totalGroups" INTEGER,
    "leaseOwner" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastAdvancedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lastFailureAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "amazon_sync_cursors_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "afn_report_rows" (
    "reportId" TEXT NOT NULL,
    "rowNum" INTEGER NOT NULL,
    "groupNum" INTEGER NOT NULL,
    "orderId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "afn_report_rows_pkey" PRIMARY KEY ("reportId","rowNum")
);

CREATE TABLE IF NOT EXISTS "afn_shipment_dates" (
    "accountId" TEXT NOT NULL,
    "amazonOrderId" TEXT NOT NULL,
    "shipmentDate" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "afn_shipment_dates_pkey" PRIMARY KEY ("accountId","amazonOrderId")
);

CREATE UNIQUE INDEX IF NOT EXISTS "amazon_sync_cursors_accountId_stream_key" ON "amazon_sync_cursors"("accountId", "stream");

CREATE INDEX IF NOT EXISTS "afn_report_rows_reportId_groupNum_idx" ON "afn_report_rows"("reportId", "groupNum");

CREATE INDEX IF NOT EXISTS "afn_report_rows_createdAt_idx" ON "afn_report_rows"("createdAt");

CREATE INDEX IF NOT EXISTS "orders_acct_channel_lastupd" ON "orders"("accountId", "fulfillmentChannel", "lastUpdateDate" DESC);

CREATE INDEX IF NOT EXISTS "orders_channel_status_shipped" ON "orders"("fulfillmentChannel", "workflowStatus", "shippedAt");
