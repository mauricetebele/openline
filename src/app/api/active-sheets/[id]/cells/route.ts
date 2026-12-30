/**
 * PATCH /api/active-sheets/:id/cells
 * Apply cell-level patches. Concurrent edits on different cells are kept;
 * same-cell writes are last-write-wins.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  applyCellPatches,
  canEditSheet,
  clampGridSize,
  parseCellPatches,
} from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canEditSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'View-only access' }, { status: 403 })
    }

    let rowCount = sheet!.rowCount
    let colCount = sheet!.colCount
    if (body?.rowCount != null || body?.colCount != null) {
      const size = clampGridSize(
        body.rowCount != null ? Number(body.rowCount) : rowCount,
        body.colCount != null ? Number(body.colCount) : colCount,
      )
      rowCount = Math.max(rowCount, size.rowCount)
      colCount = Math.max(colCount, size.colCount)
    }

    const parsed = parseCellPatches(body?.patches ?? [], rowCount, colCount)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.activeSheet.findUnique({
        where: { id: params.id },
        select: { version: true, rowCount: true, colCount: true },
      })
      if (!current) return null

      const existing = await tx.activeSheetCell.findMany({
        where: { sheetId: params.id },
        select: { row: true, col: true, value: true, format: true, version: true, updatedAt: true, updatedById: true },
      })
      const merged = applyCellPatches(
        existing.map((c) => ({
          row: c.row,
          col: c.col,
          value: c.value,
          format: c.format,
          version: c.version,
          updatedAt: c.updatedAt.getTime(),
          updatedById: c.updatedById,
        })),
        parsed.patches,
        { now: Date.now(), userId: user.dbId, startVersion: current.version },
      )

      for (const cell of merged.deleted) {
        await tx.activeSheetCell.deleteMany({
          where: { sheetId: params.id, row: cell.row, col: cell.col },
        })
      }
      for (const cell of merged.changed) {
        await tx.activeSheetCell.upsert({
          where: { sheetId_row_col: { sheetId: params.id, row: cell.row, col: cell.col } },
          update: {
            value: cell.value,
            format: cell.format,
            version: cell.version,
            updatedAt: new Date(cell.updatedAt),
            updatedById: cell.updatedById,
          },
          create: {
            sheetId: params.id,
            row: cell.row,
            col: cell.col,
            value: cell.value,
            format: cell.format,
            version: cell.version,
            updatedById: cell.updatedById,
          },
        })
      }

      let version = merged.nextVersion
      const sizeChanged = rowCount !== current.rowCount || colCount !== current.colCount
      if (merged.changed.length || merged.deleted.length || sizeChanged) {
        if (!merged.changed.length && !merged.deleted.length && sizeChanged) version += 1
        await tx.activeSheet.update({
          where: { id: params.id },
          data: {
            version,
            rowCount,
            colCount,
            lastEditedById: user.dbId,
            lastEditedAt: new Date(),
          },
        })
      }

      return {
        version,
        rowCount,
        colCount,
        changed: merged.changed.map((c) => ({ row: c.row, col: c.col, value: c.value, format: c.format, version: c.version })),
        deleted: merged.deleted,
      }
    })

    if (!result) return NextResponse.json({ error: 'Sheet not found' }, { status: 404 })
    return NextResponse.json(result)
  })
}
