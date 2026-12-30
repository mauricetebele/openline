/**
 * POST /api/active-sheets/:id/import
 * Replace sheet contents from a parsed CSV/XLSX grid (array of rows).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  canEditSheet,
  clampGridSize,
  DEFAULT_COL_COUNT,
  DEFAULT_ROW_COUNT,
  MAX_COL_COUNT,
  MAX_ROW_COUNT,
  sanitizeCellValue,
} from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const rows = Array.isArray(body?.rows) ? body.rows : null
  if (!rows) return NextResponse.json({ error: 'rows must be an array' }, { status: 400 })
  if (rows.length > MAX_ROW_COUNT) {
    return NextResponse.json({ error: `Import is limited to ${MAX_ROW_COUNT} rows` }, { status: 400 })
  }

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canEditSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'View-only access' }, { status: 403 })
    }

    const grid: string[][] = rows.map((row: unknown) => {
      if (!Array.isArray(row)) return [sanitizeCellValue(row)]
      return row.slice(0, MAX_COL_COUNT).map((cell) => sanitizeCellValue(cell))
    })
    const width = Math.max(DEFAULT_COL_COUNT, ...grid.map((r) => r.length), 1)
    const size = clampGridSize(Math.max(DEFAULT_ROW_COUNT, grid.length, 1), width)

    const result = await prisma.$transaction(async (tx) => {
      await tx.activeSheetCell.deleteMany({ where: { sheetId: params.id } })
      let version = (await tx.activeSheet.findUnique({ where: { id: params.id }, select: { version: true } }))?.version ?? 1
      const creates = []
      for (let r = 0; r < grid.length; r++) {
        for (let c = 0; c < grid[r].length; c++) {
          const value = grid[r][c]
          if (!value) continue
          version += 1
          creates.push({
            sheetId: params.id,
            row: r,
            col: c,
            value,
            version,
            updatedById: user.dbId,
          })
        }
      }
      if (creates.length) await tx.activeSheetCell.createMany({ data: creates })
      version += 1
      const updated = await tx.activeSheet.update({
        where: { id: params.id },
        data: {
          rowCount: size.rowCount,
          colCount: size.colCount,
          version,
          lastEditedById: user.dbId,
          lastEditedAt: new Date(),
        },
      })
      const cells = await tx.activeSheetCell.findMany({
        where: { sheetId: params.id },
        select: { row: true, col: true, value: true, format: true, version: true },
      })
      return { version: updated.version, rowCount: updated.rowCount, colCount: updated.colCount, cells }
    })

    return NextResponse.json(result)
  })
}
