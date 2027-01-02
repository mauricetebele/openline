/**
 * PUT /api/active-sheets/:id/snapshot
 * Save the Univer workbook snapshot for a sheet (last-write-wins).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canEditSheet } from '@/lib/active-sheets'
import {
  accessOrError,
  forbidIfCannotUse,
  loadSheetAccess,
  withActiveSheetsDb,
} from '@/lib/active-sheets-db'

export const dynamic = 'force-dynamic'

const MAX_SNAPSHOT_BYTES = 12 * 1024 * 1024 // 12 MB of JSON

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const forbidden = forbidIfCannotUse(user)
  if (forbidden) return forbidden

  const body = await req.json().catch(() => ({}))
  const snapshot = typeof body?.snapshot === 'string' ? body.snapshot : null
  if (snapshot == null) return NextResponse.json({ error: 'snapshot must be a string' }, { status: 400 })
  if (snapshot.length > MAX_SNAPSHOT_BYTES) return NextResponse.json({ error: 'Sheet is too large to save' }, { status: 413 })

  return withActiveSheetsDb(async () => {
    const sheet = await loadSheetAccess(params.id)
    const access = accessOrError(user.dbId, sheet)
    if (access instanceof NextResponse) return access
    if (!canEditSheet(user.dbId, sheet!)) {
      return NextResponse.json({ error: 'View-only access' }, { status: 403 })
    }

    const updated = await prisma.activeSheet.update({
      where: { id: params.id },
      data: {
        snapshot,
        version: { increment: 1 },
        lastEditedById: user.dbId,
        lastEditedAt: new Date(),
      },
      select: { version: true },
    })

    return NextResponse.json({ version: updated.version })
  })
}
