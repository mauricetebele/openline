/**
 * POST /api/cs-beta/[id]/feedback
 * Body: { decision: APPROVE_AS_IS | EDIT_AND_APPROVE | REJECT, reason, editedResponse? }
 * Records reviewer + timestamp. Approving a real thread sends the approved
 * reply to the buyer. Sample threads and rejections are never sent.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { sendApprovedCsBetaReply } from '@/lib/cs-beta/send'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  decision: z.enum(['APPROVE_AS_IS', 'EDIT_AND_APPROVE', 'REJECT']),
  reason: z.string().trim().min(1).max(4000),
  editedResponse: z.string().trim().max(8000).optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    include: { drafts: { orderBy: { createdAt: 'desc' }, take: 1 } },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })
  if (thread.status === 'SENT') {
    return NextResponse.json({ error: 'This reply was already sent and cannot be approved again.' }, { status: 409 })
  }

  const { decision, reason, editedResponse } = parsed.data
  if (decision === 'EDIT_AND_APPROVE' && !editedResponse) {
    return NextResponse.json({ error: 'editedResponse is required when editing and approving' }, { status: 400 })
  }
  if (decision !== 'REJECT' && !thread.proposedResponse?.trim() && decision === 'APPROVE_AS_IS') {
    return NextResponse.json({ error: 'There is no proposed response to approve' }, { status: 400 })
  }

  const approvedResponse = decision === 'APPROVE_AS_IS'
    ? thread.proposedResponse
    : decision === 'EDIT_AND_APPROVE'
      ? editedResponse!
      : null

  const nextStatus = decision === 'REJECT' ? 'REJECTED' : 'APPROVED'

  const [feedback] = await prisma.$transaction([
    prisma.csBetaFeedback.create({
      data: {
        threadId: thread.id,
        draftId: thread.drafts[0]?.id ?? null,
        decision,
        editedResponse: decision === 'EDIT_AND_APPROVE' ? editedResponse : null,
        reason,
        reviewerId: user.dbId,
        reviewerName: user.name,
        reviewerEmail: user.email,
      },
    }),
    prisma.csBetaThread.update({
      where: { id: thread.id },
      data: {
        status: nextStatus,
        approvedResponse,
      },
    }),
  ])

  if (decision === 'REJECT' || thread.isSample) {
    return NextResponse.json({
      ok: true,
      feedback,
      status: nextStatus,
      sent: false,
      sampleSkipped: thread.isSample && decision !== 'REJECT',
    })
  }

  const send = await sendApprovedCsBetaReply(thread.id, user.email)
  if (!send.ok) {
    return NextResponse.json({
      ok: true,
      feedback,
      status: 'SEND_FAILED',
      sent: false,
      error: send.error,
    })
  }

  return NextResponse.json({ ok: true, feedback, status: 'SENT', sent: true, gmailMessageId: send.gmailMessageId })
}
