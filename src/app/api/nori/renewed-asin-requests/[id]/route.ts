/**
 * GET/PATCH /api/nori/renewed-asin-requests/[id]
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`.
 * Listed in PUBLIC_PATHS in src/middleware.ts.
 *
 * GET returns the request, including caseMessageApproved (exact text the
 * seller approved for the Amazon case).
 *
 * PATCH body (all optional):
 *   { proposedTitle?, status?, newAsin?, amazonCaseId?, note?,
 *     noriRequestId?, noriStatus?: 'done'|'error', noriResult?,
 *     amazonMessage?: { body, receivedAt? },
 *     sellerReplySent?: { eventId, sentAt? } }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import {
  AMAZON_MESSAGE_MAX_LENGTH,
  parseIsoTimestamp,
} from '@/lib/renewed-asin-requests/conversation'
import {
  applyNoriRequestPatch,
  getRenewedAsinRequest,
  getSellerReplyRequestedEvent,
  latestNoriJobForRequest,
  serializeRequest,
} from '@/lib/renewed-asin-requests/store'
import { isRenewedAsinRequestStatus, parseAsin } from '@/lib/renewed-asin-requests/types'

export const dynamic = 'force-dynamic'

const patchSchema = z.object({
  proposedTitle: z.string().max(500).optional().nullable(),
  status: z.string().optional(),
  newAsin: z.string().max(20).optional().nullable(),
  amazonCaseId: z.string().max(80).optional().nullable(),
  note: z.string().max(5000).optional().nullable(),
  noriRequestId: z.string().max(80).optional().nullable(),
  noriStatus: z.enum(['done', 'error']).optional(),
  noriResult: z.string().max(10000).optional().nullable(),
  amazonMessage: z.object({
    body: z.string().min(1).max(AMAZON_MESSAGE_MAX_LENGTH),
    receivedAt: z.string().max(40).optional(),
  }).optional().nullable(),
  sellerReplySent: z.object({
    eventId: z.string().trim().min(1).max(80),
    sentAt: z.string().max(40).optional(),
  }).optional().nullable(),
})

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const request = await getRenewedAsinRequest(params.id)
  if (!request) return NextResponse.json({ ok: false, error: 'Request not found' }, { status: 404 })
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ ok: true, request: serializeRequest(request), noriJob })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  if (parsed.data.status && !isRenewedAsinRequestStatus(parsed.data.status)) {
    return NextResponse.json({ ok: false, error: 'Invalid status' }, { status: 400 })
  }

  let newAsin: string | null | undefined
  if (parsed.data.newAsin !== undefined) {
    if (!parsed.data.newAsin) newAsin = null
    else {
      const asin = parseAsin(parsed.data.newAsin)
      if (!asin) return NextResponse.json({ ok: false, error: 'New ASIN must be 10 characters' }, { status: 400 })
      newAsin = asin
    }
  }

  // Accept status asin_created together with newAsin in the same PATCH body.
  if (parsed.data.status === 'asin_created' && !newAsin) {
    const existing = await getRenewedAsinRequest(params.id)
    if (!existing?.newAsin) {
      return NextResponse.json({ ok: false, error: 'New ASIN is required when status is asin_created' }, { status: 400 })
    }
  }

  let amazonMessage: { body: string; receivedAt: string } | undefined
  if (parsed.data.amazonMessage) {
    const receivedAt = parsed.data.amazonMessage.receivedAt
      ? parseIsoTimestamp(parsed.data.amazonMessage.receivedAt)
      : new Date().toISOString()
    if (parsed.data.amazonMessage.receivedAt && !receivedAt) {
      return NextResponse.json({ ok: false, error: 'amazonMessage.receivedAt must be an ISO timestamp' }, { status: 400 })
    }
    amazonMessage = {
      body: parsed.data.amazonMessage.body,
      receivedAt: receivedAt ?? new Date().toISOString(),
    }
  }

  let sellerReplySent: { eventId: string; sentAt: string } | undefined
  if (parsed.data.sellerReplySent) {
    const requested = await getSellerReplyRequestedEvent(params.id, parsed.data.sellerReplySent.eventId)
    if (!requested) {
      return NextResponse.json({ ok: false, error: 'sellerReplySent.eventId must match a seller reply on this request' }, { status: 400 })
    }
    const sentAt = parsed.data.sellerReplySent.sentAt
      ? parseIsoTimestamp(parsed.data.sellerReplySent.sentAt)
      : new Date().toISOString()
    if (parsed.data.sellerReplySent.sentAt && !sentAt) {
      return NextResponse.json({ ok: false, error: 'sellerReplySent.sentAt must be an ISO timestamp' }, { status: 400 })
    }
    sellerReplySent = {
      eventId: parsed.data.sellerReplySent.eventId,
      sentAt: sentAt ?? new Date().toISOString(),
    }
  }

  const request = await applyNoriRequestPatch(params.id, {
    proposedTitle: parsed.data.proposedTitle,
    status: parsed.data.status && isRenewedAsinRequestStatus(parsed.data.status) ? parsed.data.status : undefined,
    newAsin,
    amazonCaseId: parsed.data.amazonCaseId,
    note: parsed.data.note,
    noriRequestId: parsed.data.noriRequestId,
    noriStatus: parsed.data.noriStatus,
    noriResult: parsed.data.noriResult,
    amazonMessage,
    sellerReplySent,
  })
  if (!request) return NextResponse.json({ ok: false, error: 'Request not found' }, { status: 404 })
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ ok: true, request: serializeRequest(request), noriJob })
}
