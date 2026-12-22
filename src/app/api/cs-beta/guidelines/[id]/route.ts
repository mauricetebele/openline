/**
 * POST /api/cs-beta/guidelines/[id] — { decision: APPROVED | REJECTED, reviewNote? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const body = await req.json().catch(() => ({})) as { decision?: string; reviewNote?: string }
  if (body.decision !== 'APPROVED' && body.decision !== 'REJECTED') {
    return NextResponse.json({ error: 'decision must be APPROVED or REJECTED' }, { status: 400 })
  }
  const existing = await prisma.csBetaGuideline.findUnique({ where: { id: params.id } })
  if (!existing) return NextResponse.json({ error: 'Guideline not found' }, { status: 404 })
  const guideline = await prisma.csBetaGuideline.update({
    where: { id: params.id },
    data: {
      status: body.decision,
      reviewedById: user.dbId,
      reviewedByName: user.name,
      reviewedAt: new Date(),
      reviewNote: body.reviewNote?.trim() || null,
    },
  })
  return NextResponse.json({ ok: true, guideline })
}
