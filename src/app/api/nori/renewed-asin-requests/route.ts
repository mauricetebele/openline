/**
 * GET /api/nori/renewed-asin-requests?status=ready
 * Nori lists Renewed ASIN requests it can pick up.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`.
 * Listed in PUBLIC_PATHS in src/middleware.ts.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { listRenewedAsinRequests, serializeRequest } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const status = req.nextUrl.searchParams.get('status')
  const requests = await listRenewedAsinRequests(status)
  return NextResponse.json({ ok: true, requests: requests.map(r => serializeRequest(r)) })
}
