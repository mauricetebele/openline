/**
 * GET /api/sales-stats
 *
 * Per-SKU sales statistics across all channels (Amazon, BackMarket, Wholesale).
 * Uses same COGS/profit calculations as profitability report.
 *
 * Query params: startDate, endDate, channel, customerId, sku, includeFba
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { computeSalesStats, salesStatsQueryFromSearch } from '@/lib/sales-stats'

export const maxDuration = 60

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const parsed = salesStatsQueryFromSearch(req.nextUrl.searchParams)
  if ('error' in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 })
  }

  try {
    const result = await computeSalesStats(parsed)
    return NextResponse.json(result)
  } catch (err) {
    console.error('[sales-stats]', err)
    return NextResponse.json({ error: 'Failed to load sales statistics' }, { status: 500 })
  }
}
