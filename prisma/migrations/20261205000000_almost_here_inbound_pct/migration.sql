-- "Almost Here" presell support on purchase orders.
-- Additive, defaulted columns — non-breaking for existing rows.
ALTER TABLE "purchase_orders" ADD COLUMN "almostHere" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "purchase_orders" ADD COLUMN "inboundPushPct" INTEGER NOT NULL DEFAULT 100;
