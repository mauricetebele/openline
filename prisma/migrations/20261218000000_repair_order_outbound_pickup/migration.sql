-- Repair orders: record that the repair vendor picked the units up (instead of
-- us shipping them out). NULL = not picked up (shipped / not yet sent).
ALTER TABLE "repair_orders" ADD COLUMN IF NOT EXISTS "outboundPickedUpAt" TIMESTAMP(3);
