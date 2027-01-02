/**
 * POST /api/renewed-asin-requests/[id]/reply
 * Records a seller_reply_requested event and dispatches `renewed_asin_reply`
 * so Nori can post the message to the Amazon case exactly as written.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { SELLER_REPLY_MAX_LENGTH } from '@/lib/renewed-asin-requests/conversation'
import { buildRenewedAsinReplyNoriPayload, dispatchRenewedAsinNoriJob } from '@/lib/renewed-asin-requests/nori'
import {
  getRenewedAsinRequest,
  latestNoriJobForRequest,
  requestSellerReply,
  serializeRequest,
} from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  message: z.string(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const message = parsed.data.message.trim()
  if (message.length < 1 || message.length > SELLER_REPLY_MAX_LENGTH) {
    return NextResponse.json({ error: `Reply must be 1 to ${SELLER_REPLY_MAX_LENGTH} characters` }, { status: 400 })
  }

  const existing = await getRenewedAsinRequest(params.id)
  if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (!existing.amazonCaseId?.trim()) {
    return NextResponse.json({ error: 'Amazon case ID is required to reply' }, { status: 400 })
  }

  const recorded = await requestSellerReply(params.id, message, actorFromUser(auth.user))
  if (!recorded.ok) {
    return NextResponse.json({ error: recorded.error }, { status: recorded.status })
  }

  const payload = buildRenewedAsinReplyNoriPayload(recorded.request, message, recorded.event.id)
  const result = await dispatchRenewedAsinNoriJob(
    'renewed_asin_reply',
    params.id,
    auth.user.name || auth.user.email,
    auth.user.dbId,
    {
      amazonCaseId: payload.amazonCaseId,
      replyMessage: payload.replyMessage,
      replyEventId: payload.replyEventId,
    },
  )
  const request = await getRenewedAsinRequest(params.id)
  const noriJob = await latestNoriJobForRequest(params.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: request ? serializeRequest(request) : null, noriJob }, { status: result.httpStatus })
  }
  return NextResponse.json({
    ok: true,
    message: `Nori will post this to Amazon case ${existing.amazonCaseId.trim()}`,
    request: request ? serializeRequest(request) : null,
    noriJob,
  })
}
