/**
 * POST /api/renewed-asin-requests/[id]/refresh
 * Dispatches `renewed_asin_refresh` so Nori can check the Amazon case now.
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { dispatchRenewedAsinNoriJob } from '@/lib/renewed-asin-requests/nori'
import { getRenewedAsinRequest, latestNoriJobForRequest, serializeRequest } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const existing = await getRenewedAsinRequest(params.id)
  if (!existing) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  if (!existing.amazonCaseId?.trim()) {
    return NextResponse.json({ error: 'Amazon case ID is required to refresh status' }, { status: 400 })
  }

  const result = await dispatchRenewedAsinNoriJob('renewed_asin_refresh', params.id, auth.user.name || auth.user.email, auth.user.dbId)
  const request = await getRenewedAsinRequest(params.id)
  const noriJob = await latestNoriJobForRequest(params.id)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: request ? serializeRequest(request) : null, noriJob }, { status: result.httpStatus })
  }
  return NextResponse.json({
    ok: true,
    message: `Nori is checking case ${existing.amazonCaseId.trim()}…`,
    request: request ? serializeRequest(request) : null,
    noriJob,
  })
}
