-- Univer workbook snapshot for Active Sheets (replaces per-cell rows).
ALTER TABLE "active_sheets" ADD COLUMN IF NOT EXISTS "snapshot" TEXT;
