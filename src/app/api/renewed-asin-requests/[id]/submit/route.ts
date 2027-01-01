/**
 * POST /api/renewed-asin-requests/[id]/submit
 * Marks the request submitted_to_amazon and dispatches `renewed_asin_submit`.
 * Nori's Amazon Renewed outreach lands in a later phase; v1 records the job.
 */
import { NextRequest, NextResponse } from 'next/server'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { dispatchRenewedAsinNoriJob } from '@/lib/renewed-asin-requests/nori'
import {
  getRenewedAsinRequest,
  latestNoriJobForRequest,
  serializeRequest,
  updateRenewedAsinRequest,
} from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const existing = await getRenewedAsinRequest(params.id)
  if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (!existing.assignedUpc) {
    return NextResponse.json({ error: 'Assign a UPC before submitting to Amazon' }, { status: 400 })
  }
  if (!existing.newTitle?.trim()) {
    return NextResponse.json({ error: 'Title for the Newly Created ASIN is required' }, { status: 400 })
  }
  if (existing.status === 'asin_created') {
    return NextResponse.json({ error: 'This request already has a created ASIN' }, { status: 409 })
  }

  await updateRenewedAsinRequest(params.id, { status: 'submitted_to_amazon' }, actorFromUser(auth.user))
  const result = await dispatchRenewedAsinNoriJob('renewed_asin_submit', params.id, auth.user.name || auth.user.email, auth.user.dbId)
  const request = await getRenewedAsinRequest(params.id)
  const noriJob = await latestNoriJobForRequest(params.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: request ? serializeRequest(request) : null, noriJob }, { status: result.httpStatus })
  }
  return NextResponse.json({
    ok: true,
    message: 'Request sent to Nori, results will show up in your Grok Bot chat',
    request: request ? serializeRequest(request) : null,
    noriJob,
  })
}
