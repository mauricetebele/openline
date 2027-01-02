/**
 * GET    /api/active-sheets/:id — sheet metadata, cells, shares, presence
 * PATCH  /api/active-sheets/:id — rename (owner or editor)
 * DELETE /api/active-sheets/:id — owner only
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  canEditSheet,
  canManageSheet,
  normalizeSheetName,
  PRESENCE_WINDOW_MS,
} from '@/lib/active-sheets'
import {
  accessOrError,
  bumpSheet,
  forbidIfCannotUse,
  loadSheetAccess,
  touchPresence,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access

    await touchPresence(params.id, user.dbId)

    const since = new Date(Date.now() - PRESENCE_WINDOW_MS)
    const [cells, shares, presence] = await Promise.all([
      prisma.activeSheetCell.findMany({
        where: { sheetId: params.id },
        select: { row: true, col: true, value: true, format: true, version: true, updatedAt: true, updatedById: true },
      }),
      prisma.activeSheetShare.findMany({
        where: { sheetId: params.id },
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { user: { name: 'asc' } },
      }),
      prisma.activeSheetPresence.findMany({
        where: { sheetId: params.id, lastSeenAt: { gte: since } },
        include: { user: { select: { id: true, name: true } } },
      }),
    ])

    return NextResponse.json({
      id: sheet!.id,
      name: sheet!.name,
      ownerId: sheet!.ownerId,
      ownerName: sheet!.owner.name,
      lastEditedAt: sheet!.lastEditedAt.toISOString(),
      lastEditedByName: sheet!.lastEditedBy?.name ?? sheet!.owner.name,
      version: sheet!.version,
      rowCount: sheet!.rowCount,
      colCount: sheet!.colCount,
      snapshot: sheet!.snapshot,
      access: access.access,
      canEdit: canEditSheet(user.dbId, sheet!),
      canManage: canManageSheet(user.dbId, sheet!),
      cells: cells.map((c) => ({
        row: c.row,
        col: c.col,
        value: c.value,
        format: c.format,
        version: c.version,
        updatedAt: c.updatedAt.toISOString(),
        updatedById: c.updatedById,
      })),
      shares: shares.map((s) => ({
        userId: s.userId,
        name: s.user.name,
        email: s.user.email,
        permission: s.permission,
      })),
      viewers: presence
        .filter((p) => p.userId !== user.dbId)
        .map((p) => ({ id: p.user.id, name: p.user.name })),
    })
  })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const name = normalizeSheetName(body?.name)
  if (!name) return NextResponse.json({ error: 'Name is required' }, { status: 400 })

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canEditSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'View-only access' }, { status: 403 })
    }

    const updated = await bumpSheet(params.id, user.dbId, { name, version: sheet!.version + 1 })
    return NextResponse.json({
      id: updated.id,
      name: updated.name,
      version: updated.version,
      lastEditedAt: updated.lastEditedAt.toISOString(),
    })
  })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canManageSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'Only the owner can delete this sheet' }, { status: 403 })
    }
    await prisma.activeSheet.delete({ where: { id: params.id } })
    return NextResponse.json({ ok: true })
  })
}
