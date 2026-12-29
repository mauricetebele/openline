/**
 * GET /api/returns/forecast/locate?q=<order # or tracking #>
 *
 * Finds a single MFN return by order id or return tracking number and reports
 * the day it belongs on in the forecast (its effective landing date = actual
 * delivery date when delivered, else the carrier estimate). The forecast UI uses
 * this to jump the window to that date and highlight the row.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const q = req.nextUrl.searchParams.get('q')?.trim()
  if (!q) return NextResponse.json({ error: 'A search query is required' }, { status: 400 })

  // Prefer an exact match on order id or tracking #, then fall back to contains.
  const exact = { mode: 'insensitive' as const, equals: q }
  const loose = { mode: 'insensitive' as const, contains: q }
  const candidates = await prisma.mFNReturn.findMany({
    where: {
      OR: [
        { orderId: exact }, { trackingNumber: exact },
        { orderId: loose }, { trackingNumber: loose },
      ],
    },
    select: {
      id: true, orderId: true, trackingNumber: true,
      deliveredAt: true, estimatedDelivery: true,
    },
    take: 25,
  })

  if (candidates.length === 0) return NextResponse.json({ found: false })

  const qLower = q.toLowerCase()
  // Rank: exact order/tracking match first, then rows that actually have a date
  // to place on the forecast, then most-recently-relevant.
  const score = (r: typeof candidates[number]) => {
    let s = 0
    if (r.orderId.toLowerCase() === qLower || r.trackingNumber?.toLowerCase() === qLower) s += 100
    if (r.deliveredAt || r.estimatedDelivery) s += 10
    return s
  }
  const best = candidates.slice().sort((a, b) => score(b) - score(a))[0]
  const eff = best.deliveredAt ?? best.estimatedDelivery

  return NextResponse.json({
    found: true,
    id: best.id,
    orderId: best.orderId,
    trackingNumber: best.trackingNumber,
    delivered: !!best.deliveredAt,
    // UTC calendar date (matches the forecast bucket `date` format); null when
    // the return has neither a delivery date nor a carrier estimate yet.
    landingDate: eff ? eff.toISOString().slice(0, 10) : null,
    multiple: candidates.length > 1,
  })
}
