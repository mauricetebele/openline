-- Add per-cell text formatting (bold/italic/font/colors/align) as JSON.
ALTER TABLE "active_sheet_cells" ADD COLUMN IF NOT EXISTS "format" TEXT;
