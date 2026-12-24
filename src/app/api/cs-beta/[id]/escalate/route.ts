/**
 * POST /api/cs-beta/[id]/escalate
 * Body: { note: string }
 * CS Beta users escalate a thread to admin. A non-empty note is required.
 * Creates an unarchived alert that admins see on the CS Beta Alerts view.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { parseEscalationNote, serializeEscalation } from '@/lib/cs-beta/escalation'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const body = await req.json().catch(() => ({})) as { note?: unknown }
  const parsed = parseEscalationNote(body.note)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: { id: true },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  const existing = await prisma.csBetaEscalation.findFirst({
    where: { threadId: thread.id, archivedAt: null },
    orderBy: { createdAt: 'desc' },
  })
  if (existing) {
    return NextResponse.json({
      error: 'This thread already has an active escalation.',
      escalation: serializeEscalation(existing),
    }, { status: 409 })
  }

  const escalation = await prisma.csBetaEscalation.create({
    data: {
      threadId: thread.id,
      note: parsed.note,
      escalatedById: user.dbId,
      escalatedByName: user.name,
      escalatedByEmail: user.email,
    },
  })

  return NextResponse.json({ ok: true, escalation: serializeEscalation(escalation) })
}
