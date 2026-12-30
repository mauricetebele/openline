/**
 * GET /api/active-sheets/:id/sync?since=<version>
 * Short-interval poll used for live collaboration on Vercel serverless.
 * Returns cells changed after `since`, current grid size, and who is viewing.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canEditSheet, canManageSheet, PRESENCE_WINDOW_MS } from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
  touchPresence,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const since = Math.max(0, Number(req.nextUrl.searchParams.get('since') ?? '0') || 0)

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access

    await touchPresence(params.id, user.dbId)

    const [cells, presence] = await Promise.all([
      prisma.activeSheetCell.findMany({
        where: { sheetId: params.id },
        select: { row: true, col: true, value: true, format: true, version: true },
      }),
      prisma.activeSheetPresence.findMany({
        where: {
          sheetId: params.id,
          lastSeenAt: { gte: new Date(Date.now() - PRESENCE_WINDOW_MS) },
        },
        include: { user: { select: { id: true, name: true } } },
      }),
    ])

    return NextResponse.json({
      version: sheet!.version,
      name: sheet!.name,
      rowCount: sheet!.rowCount,
      colCount: sheet!.colCount,
      lastEditedAt: sheet!.lastEditedAt.toISOString(),
      lastEditedByName: sheet!.lastEditedBy?.name ?? sheet!.owner.name,
      access: access.access,
      canEdit: canEditSheet(user.dbId, sheet!),
      canManage: canManageSheet(user.dbId, sheet!),
      unchanged: sheet!.version === since,
      full: true,
      cells: cells.map((c) => ({ row: c.row, col: c.col, value: c.value, format: c.format, version: c.version })),
      viewers: presence
        .filter((p) => p.userId !== user.dbId)
        .map((p) => ({ id: p.user.id, name: p.user.name })),
    })
  })
}
