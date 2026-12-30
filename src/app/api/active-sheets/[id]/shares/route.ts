/**
 * GET /api/active-sheets/:id/shares — current share list (anyone with access)
 * PUT /api/active-sheets/:id/shares — replace shares (owner only)
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canManageSheet, canUseActiveSheets } from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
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

    const shares = await prisma.activeSheetShare.findMany({
      where: { sheetId: params.id },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: 'asc' } },
    })
    return NextResponse.json({
      shares: shares.map((s) => ({
        userId: s.userId,
        name: s.user.name,
        email: s.user.email,
        permission: s.permission,
      })),
    })
  })
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const incoming = Array.isArray(body?.shares) ? body.shares : null
  if (!incoming) return NextResponse.json({ error: 'shares must be an array' }, { status: 400 })

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canManageSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'Only the owner can change sharing' }, { status: 403 })
    }

    const cleaned: Array<{ userId: string; permission: 'VIEW' | 'EDIT' }> = []
    const seen = new Set<string>()
    for (const item of incoming) {
      const userId = typeof item?.userId === 'string' ? item.userId : ''
      const permission = item?.permission === 'VIEW' ? 'VIEW' : item?.permission === 'EDIT' ? 'EDIT' : null
      if (!userId || !permission) return NextResponse.json({ error: 'Invalid share entry' }, { status: 400 })
      if (userId === sheet!.ownerId) continue
      if (seen.has(userId)) continue
      seen.add(userId)
      cleaned.push({ userId, permission })
    }

    if (cleaned.length) {
      const targets = await prisma.user.findMany({
        where: { id: { in: cleaned.map((s) => s.userId) } },
        select: { id: true, role: true, secondaryRoles: true },
      })
      const allowed = new Set(targets.filter((t) => canUseActiveSheets(t)).map((t) => t.id))
      if (cleaned.some((s) => !allowed.has(s.userId))) {
        return NextResponse.json({ error: 'Can only share with Openline team members' }, { status: 400 })
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.activeSheetShare.deleteMany({ where: { sheetId: params.id } })
      if (cleaned.length) {
        await tx.activeSheetShare.createMany({
          data: cleaned.map((s) => ({
            sheetId: params.id,
            userId: s.userId,
            permission: s.permission,
          })),
        })
      }
      await tx.activeSheet.update({
        where: { id: params.id },
        data: { version: { increment: 1 } },
      })
    })

    const shares = await prisma.activeSheetShare.findMany({
      where: { sheetId: params.id },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: 'asc' } },
    })
    return NextResponse.json({
      shares: shares.map((s) => ({
        userId: s.userId,
        name: s.user.name,
        email: s.user.email,
        permission: s.permission,
      })),
    })
  })
}
