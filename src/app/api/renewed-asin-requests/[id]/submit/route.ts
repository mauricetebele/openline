/**
 * POST /api/renewed-asin-requests/[id]/submit
 * Saves the approved Amazon case message, marks the request sending_to_amazon,
 * and dispatches `renewed_asin_submit` with `approvedMessage`.
 * Nori creates the Amazon case, sends that exact text, then PATCHes
 * amazonCaseId (and typically status submitted_to_amazon).
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { CASE_MESSAGE_MAX_LENGTH } from '@/lib/renewed-asin-requests/case-message'
import { dispatchRenewedAsinNoriJob } from '@/lib/renewed-asin-requests/nori'
import {
  approveCaseMessageAndMarkSending,
  getRenewedAsinRequest,
  latestNoriJobForRequest,
  revertFailedCaseSend,
  serializeRequest,
} from '@/lib/renewed-asin-requests/store'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  approvedMessage: z.string(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const approvedMessage = parsed.data.approvedMessage.trim()
  if (approvedMessage.length < 1 || approvedMessage.length > CASE_MESSAGE_MAX_LENGTH) {
    return NextResponse.json({ error: `Case message must be 1 to ${CASE_MESSAGE_MAX_LENGTH} characters` }, { status: 400 })
  }

  const existing = await getRenewedAsinRequest(params.id)
  if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (existing.amazonCaseId?.trim()) {
    return NextResponse.json({ error: 'This request already has an Amazon case ID' }, { status: 409 })
  }

  const pending = await prisma.noriRequest.findFirst({
    where: {
      action: 'renewed_asin_submit',
      orderId: params.id,
      status: 'pending',
      createdAt: { gte: new Date(Date.now() - 15 * 60_000) },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (pending) {
    const request = await getRenewedAsinRequest(params.id)
    const noriJob = await latestNoriJobForRequest(params.id)
    return NextResponse.json({
      error: 'A submit job is already pending for this request',
      request: request ? serializeRequest(request) : null,
      noriJob,
    }, { status: 409 })
  }

  const actor = actorFromUser(auth.user)
  const approved = await approveCaseMessageAndMarkSending(params.id, approvedMessage, actor)
  if (!approved.ok) {
    return NextResponse.json({ error: approved.error }, { status: approved.status })
  }

  const result = await dispatchRenewedAsinNoriJob(
    'renewed_asin_submit',
    params.id,
    auth.user.name || auth.user.email,
    auth.user.dbId,
    { approvedMessage },
  )
  if (!result.ok) {
    await revertFailedCaseSend(params.id, approved.previousStatus, actor)
  }
  const request = await getRenewedAsinRequest(params.id)
  const noriJob = await latestNoriJobForRequest(params.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: request ? serializeRequest(request) : null, noriJob }, { status: result.httpStatus })
  }
  return NextResponse.json({
    ok: true,
    message: 'Approved message sent to Nori. The Amazon case will show up on this request.',
    request: request ? serializeRequest(request) : null,
    noriJob,
  })
}
