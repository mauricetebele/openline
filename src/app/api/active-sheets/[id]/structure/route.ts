/**
 * POST /api/active-sheets/:id/structure
 * Add or delete a row/column. Cell coordinates are shifted so concurrent
 * editors keep the same logical cells after the change.
 *
 * body: { action: 'insert-row' | 'delete-row' | 'insert-col' | 'delete-col', index: number }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canEditSheet, MAX_COL_COUNT, MAX_ROW_COUNT } from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

const ACTIONS = new Set(['insert-row', 'delete-row', 'insert-col', 'delete-col'])

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const action = typeof body?.action === 'string' ? body.action : ''
  const index = Number(body?.index)
  if (!ACTIONS.has(action) || !Number.isInteger(index) || index < 0) {
    return NextResponse.json({ error: 'Invalid structure change' }, { status: 400 })
  }

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canEditSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'View-only access' }, { status: 403 })
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.activeSheet.findUnique({ where: { id: params.id } })
      if (!current) return { error: 'Sheet not found' as const, status: 404 }

      let rowCount = current.rowCount
      let colCount = current.colCount

      if (action === 'insert-row') {
        if (index > rowCount) return { error: 'Row index out of range' as const, status: 400 }
        if (rowCount >= MAX_ROW_COUNT) return { error: 'Sheet is at the row limit' as const, status: 400 }
        const cells = await tx.activeSheetCell.findMany({
          where: { sheetId: params.id, row: { gte: index } },
          orderBy: { row: 'desc' },
        })
        for (const cell of cells) {
          await tx.activeSheetCell.update({ where: { id: cell.id }, data: { row: cell.row + 1 } })
        }
        rowCount += 1
      } else if (action === 'delete-row') {
        if (index >= rowCount) return { error: 'Row index out of range' as const, status: 400 }
        if (rowCount <= 1) return { error: 'A sheet needs at least one row' as const, status: 400 }
        await tx.activeSheetCell.deleteMany({ where: { sheetId: params.id, row: index } })
        const cells = await tx.activeSheetCell.findMany({
          where: { sheetId: params.id, row: { gt: index } },
          orderBy: { row: 'asc' },
        })
        for (const cell of cells) {
          await tx.activeSheetCell.update({ where: { id: cell.id }, data: { row: cell.row - 1 } })
        }
        rowCount -= 1
      } else if (action === 'insert-col') {
        if (index > colCount) return { error: 'Column index out of range' as const, status: 400 }
        if (colCount >= MAX_COL_COUNT) return { error: 'Sheet is at the column limit' as const, status: 400 }
        const cells = await tx.activeSheetCell.findMany({
          where: { sheetId: params.id, col: { gte: index } },
          orderBy: { col: 'desc' },
        })
        for (const cell of cells) {
          await tx.activeSheetCell.update({ where: { id: cell.id }, data: { col: cell.col + 1 } })
        }
        colCount += 1
      } else {
        if (index >= colCount) return { error: 'Column index out of range' as const, status: 400 }
        if (colCount <= 1) return { error: 'A sheet needs at least one column' as const, status: 400 }
        await tx.activeSheetCell.deleteMany({ where: { sheetId: params.id, col: index } })
        const cells = await tx.activeSheetCell.findMany({
          where: { sheetId: params.id, col: { gt: index } },
          orderBy: { col: 'asc' },
        })
        for (const cell of cells) {
          await tx.activeSheetCell.update({ where: { id: cell.id }, data: { col: cell.col - 1 } })
        }
        colCount -= 1
      }

      const updated = await tx.activeSheet.update({
        where: { id: params.id },
        data: {
          rowCount,
          colCount,
          version: { increment: 1 },
          lastEditedById: user.dbId,
          lastEditedAt: new Date(),
        },
      })

      const cells = await tx.activeSheetCell.findMany({
        where: { sheetId: params.id },
        select: { row: true, col: true, value: true, format: true, version: true },
      })

      return {
        version: updated.version,
        rowCount: updated.rowCount,
        colCount: updated.colCount,
        cells,
      }
    })

    if ('error' in result) {
      return NextResponse.json({ error: result.error }, { status: result.status })
    }
    return NextResponse.json(result)
  })
}
