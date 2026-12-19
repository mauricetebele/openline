/**
 * GET /api/sales-stats/export
 *
 * CSV export — same filters as /api/sales-stats, returns downloadable CSV.
 * Computes in-process so a long date range does not depend on a second
 * HTTP hop back into /api/sales-stats.
 */
import { NextRequest, NextResponse } from 'next/server'
import { stringify } from 'csv-stringify/sync'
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
    const data = await computeSalesStats(parsed)
    const rows = data.rows.map((r) => ({
      SKU: r.sku,
      Title: r.title,
      Channel: r.channel,
      'Units Sold': r.unitsSold,
      Revenue: r.revenue,
      COGS: r.cogs,
      Commission: r.commission,
      Shipping: r.shipping,
      'Cost Codes': r.costCodes,
      Profit: r.profit,
      'Margin %': r.margin,
    }))

    const csv = stringify(rows, {
      header: true,
      columns: ['SKU', 'Title', 'Channel', 'Units Sold', 'Revenue', 'COGS', 'Commission', 'Shipping', 'Cost Codes', 'Profit', 'Margin %'],
    })

    const startDate = parsed.startDate
    const endDate = parsed.endDate

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sales-stats-${startDate}-to-${endDate}.csv"`,
      },
    })
  } catch (err) {
    console.error('[sales-stats/export]', err)
    return NextResponse.json({ error: 'Failed to export sales statistics' }, { status: 500 })
  }
}
