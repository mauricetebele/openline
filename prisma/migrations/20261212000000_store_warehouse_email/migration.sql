-- Warehouse recipient for emailed pick lists. Additive, nullable.
ALTER TABLE "store_settings" ADD COLUMN "warehouseEmail" TEXT;
