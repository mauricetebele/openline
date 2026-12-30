-- ActiveSheets: in-app shared spreadsheets for warehouse serials and team data.
-- Idempotent so this can be applied safely to production Neon by hand.
-- The app never runs `prisma migrate deploy` against production.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ActiveSheetPermission') THEN
    CREATE TYPE "ActiveSheetPermission" AS ENUM ('VIEW', 'EDIT');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "active_sheets" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "lastEditedById" TEXT,
  "lastEditedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "version" INTEGER NOT NULL DEFAULT 1,
  "rowCount" INTEGER NOT NULL DEFAULT 40,
  "colCount" INTEGER NOT NULL DEFAULT 8,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "active_sheets_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "active_sheets_ownerId_idx" ON "active_sheets"("ownerId");
CREATE INDEX IF NOT EXISTS "active_sheets_lastEditedAt_idx" ON "active_sheets"("lastEditedAt");

CREATE TABLE IF NOT EXISTS "active_sheet_shares" (
  "id" TEXT NOT NULL,
  "sheetId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "permission" "ActiveSheetPermission" NOT NULL DEFAULT 'EDIT',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "active_sheet_shares_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "active_sheet_shares_sheetId_userId_key" ON "active_sheet_shares"("sheetId", "userId");
CREATE INDEX IF NOT EXISTS "active_sheet_shares_userId_idx" ON "active_sheet_shares"("userId");

CREATE TABLE IF NOT EXISTS "active_sheet_cells" (
  "id" TEXT NOT NULL,
  "sheetId" TEXT NOT NULL,
  "row" INTEGER NOT NULL,
  "col" INTEGER NOT NULL,
  "value" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedById" TEXT,
  CONSTRAINT "active_sheet_cells_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "active_sheet_cells_sheetId_row_col_key" ON "active_sheet_cells"("sheetId", "row", "col");
CREATE INDEX IF NOT EXISTS "active_sheet_cells_sheetId_version_idx" ON "active_sheet_cells"("sheetId", "version");

CREATE TABLE IF NOT EXISTS "active_sheet_presence" (
  "sheetId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "active_sheet_presence_pkey" PRIMARY KEY ("sheetId", "userId")
);

CREATE INDEX IF NOT EXISTS "active_sheet_presence_lastSeenAt_idx" ON "active_sheet_presence"("lastSeenAt");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheets_ownerId_fkey') THEN
    ALTER TABLE "active_sheets"
      ADD CONSTRAINT "active_sheets_ownerId_fkey"
      FOREIGN KEY ("ownerId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheets_lastEditedById_fkey') THEN
    ALTER TABLE "active_sheets"
      ADD CONSTRAINT "active_sheets_lastEditedById_fkey"
      FOREIGN KEY ("lastEditedById") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_shares_sheetId_fkey') THEN
    ALTER TABLE "active_sheet_shares"
      ADD CONSTRAINT "active_sheet_shares_sheetId_fkey"
      FOREIGN KEY ("sheetId") REFERENCES "active_sheets"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_shares_userId_fkey') THEN
    ALTER TABLE "active_sheet_shares"
      ADD CONSTRAINT "active_sheet_shares_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_cells_sheetId_fkey') THEN
    ALTER TABLE "active_sheet_cells"
      ADD CONSTRAINT "active_sheet_cells_sheetId_fkey"
      FOREIGN KEY ("sheetId") REFERENCES "active_sheets"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_cells_updatedById_fkey') THEN
    ALTER TABLE "active_sheet_cells"
      ADD CONSTRAINT "active_sheet_cells_updatedById_fkey"
      FOREIGN KEY ("updatedById") REFERENCES "users"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_presence_sheetId_fkey') THEN
    ALTER TABLE "active_sheet_presence"
      ADD CONSTRAINT "active_sheet_presence_sheetId_fkey"
      FOREIGN KEY ("sheetId") REFERENCES "active_sheets"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'active_sheet_presence_userId_fkey') THEN
    ALTER TABLE "active_sheet_presence"
      ADD CONSTRAINT "active_sheet_presence_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "users"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
