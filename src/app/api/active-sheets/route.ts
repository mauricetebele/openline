/**
 * GET  /api/active-sheets — sheets I own and sheets shared with me
 * POST /api/active-sheets — create a named sheet
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  DEFAULT_COL_COUNT,
  DEFAULT_ROW_COUNT,
  normalizeSheetName,
} from '@/lib/active-sheets'
import { forbidIfCannotUse, withActiveSheetsDb } from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

function serializeListItem(sheet: {
  id: string
  name: string
  ownerId: string
  lastEditedAt: Date
  updatedAt: Date
  owner: { id: string; name: string }
  lastEditedBy: { id: string; name: string } | null
  shares?: { permission: string }[]
}, meId: string) {
  const mine = sheet.ownerId === meId
  return {
    id: sheet.id,
    name: sheet.name,
    ownerId: sheet.ownerId,
    ownerName: sheet.owner.name,
    lastEditedAt: sheet.lastEditedAt.toISOString(),
    lastEditedByName: sheet.lastEditedBy?.name ?? sheet.owner.name,
    mine,
    permission: mine ? 'OWNER' : (sheet.shares?.[0]?.permission ?? 'VIEW'),
  }
}

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  return withActiveSheetsDb(async () => {
    const [owned, shared] = await Promise.all([
      prisma.activeSheet.findMany({
        where: { ownerId: user.dbId },
        include: {
          owner: { select: { id: true, name: true } },
          lastEditedBy: { select: { id: true, name: true } },
        },
        orderBy: { lastEditedAt: 'desc' },
      }),
      prisma.activeSheetShare.findMany({
        where: { userId: user.dbId },
        include: {
          sheet: {
            include: {
              owner: { select: { id: true, name: true } },
              lastEditedBy: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { sheet: { lastEditedAt: 'desc' } },
      }),
    ])

    return NextResponse.json({
      owned: owned.map((s) => serializeListItem(s, user.dbId)),
      shared: shared.map((row) => serializeListItem({ ...row.sheet, shares: [{ permission: row.permission }] }, user.dbId)),
    })
  })
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const name = normalizeSheetName(body?.name) ?? 'Untitled sheet'

  return withActiveSheetsDb(async () => {
    const sheet = await prisma.activeSheet.create({
      data: {
        name,
        ownerId: user.dbId,
        lastEditedById: user.dbId,
        rowCount: DEFAULT_ROW_COUNT,
        colCount: DEFAULT_COL_COUNT,
      },
    })
    return NextResponse.json({ id: sheet.id, name: sheet.name }, { status: 201 })
  })
}
