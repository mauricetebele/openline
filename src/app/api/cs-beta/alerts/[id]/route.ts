/**
 * POST /api/cs-beta/alerts/[id]
 * Body: { archived: boolean }
 * ADMIN only. Archive or unarchive a CS Beta escalation alert.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAlertsAdmin } from '@/lib/cs-beta/admin'
import { serializeEscalation } from '@/lib/cs-beta/escalation'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  archived: z.boolean(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAlertsAdmin()
  if (!isAuthUser(user)) return user

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'archived boolean is required' }, { status: 400 })
  }

  const existing = await prisma.csBetaEscalation.findUnique({ where: { id: params.id } })
  if (!existing) return NextResponse.json({ error: 'Alert not found' }, { status: 404 })

  const archived = parsed.data.archived
  if (archived && existing.archivedAt) {
    return NextResponse.json({ ok: true, escalation: serializeEscalation(existing) })
  }
  if (!archived && !existing.archivedAt) {
    return NextResponse.json({ ok: true, escalation: serializeEscalation(existing) })
  }

  if (!archived) {
    const active = await prisma.csBetaEscalation.findFirst({
      where: { threadId: existing.threadId, archivedAt: null, id: { not: existing.id } },
    })
    if (active) {
      return NextResponse.json({
        error: 'This thread already has an active escalation. Archive that alert before unarchiving this one.',
      }, { status: 409 })
    }
  }

  const escalation = await prisma.csBetaEscalation.update({
    where: { id: existing.id },
    data: archived
      ? { archivedAt: new Date(), archivedById: user.dbId, archivedByName: user.name }
      : { archivedAt: null, archivedById: null, archivedByName: null },
  })

  const unarchivedCount = await prisma.csBetaEscalation.count({ where: { archivedAt: null } })
  return NextResponse.json({ ok: true, escalation: serializeEscalation(escalation), unarchivedCount })
}
