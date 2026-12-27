-- GWS Bot: global switch, watched GoWholesale products, Nori run log.
-- Idempotent (safe to re-run via Neon HTTPS).

CREATE TABLE IF NOT EXISTS "gws_bot_config" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "updatedBy" TEXT,
  CONSTRAINT "gws_bot_config_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "gws_bot_products" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "sku" TEXT,
  "baseId" TEXT,
  "url" TEXT,
  "maxQty" INTEGER,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "notes" TEXT,
  "conditionCaps" JSONB NOT NULL DEFAULT '[]',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "gws_bot_products_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "gws_bot_products_sku_idx" ON "gws_bot_products"("sku");
CREATE INDEX IF NOT EXISTS "gws_bot_products_baseId_idx" ON "gws_bot_products"("baseId");

CREATE TABLE IF NOT EXISTS "gws_bot_run_logs" (
  "id" TEXT NOT NULL,
  "productId" TEXT,
  "productTitle" TEXT NOT NULL,
  "sku" TEXT,
  "url" TEXT,
  "condition" TEXT,
  "unitPrice" DOUBLE PRECISION,
  "qty" INTEGER,
  "status" TEXT NOT NULL,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "gws_bot_run_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "gws_bot_run_logs_createdAt_idx" ON "gws_bot_run_logs"("createdAt");
CREATE INDEX IF NOT EXISTS "gws_bot_run_logs_productId_idx" ON "gws_bot_run_logs"("productId");

DO $$ BEGIN
  ALTER TABLE "gws_bot_run_logs" ADD CONSTRAINT "gws_bot_run_logs_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "gws_bot_products"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
