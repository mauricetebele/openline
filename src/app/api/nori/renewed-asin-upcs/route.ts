/**
 * GET /api/nori/renewed-asin-upcs — available blank UPC count for Nori.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`.
 * Listed in PUBLIC_PATHS in src/middleware.ts.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { availableUpcCount } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied
  return NextResponse.json({ ok: true, available: await availableUpcCount() })
}
