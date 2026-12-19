/**
 * GET /api/sales-stats
 *
 * Per-SKU sales statistics across all channels (Amazon, BackMarket, Wholesale).
 * Uses same COGS/profit calculations as profitability report.
 *
 * Query params: startDate, endDate, channel, customerId, sku, includeFba
 * stream=1 returns NDJSON progress events, then the same { summary, rows } result.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { computeSalesStats, salesStatsQueryFromSearch, type SalesStatsProgress } from '@/lib/sales-stats'

export const maxDuration = 60

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const parsed = salesStatsQueryFromSearch(req.nextUrl.searchParams)
  if ('error' in parsed) {
    return NextResponse.json({ error: parsed.error }, { status: 400 })
  }

  const stream = req.nextUrl.searchParams.get('stream') === '1'
  if (!stream) {
    try {
      const result = await computeSalesStats(parsed)
      return NextResponse.json(result)
    } catch (err) {
      console.error('[sales-stats]', err)
      return NextResponse.json({ error: 'Failed to load sales statistics' }, { status: 500 })
    }
  }

  const encoder = new TextEncoder()
  const body = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(JSON.stringify(payload) + '\n'))
      }
      try {
        const result = await computeSalesStats(parsed, (progress: SalesStatsProgress) => {
          send({ type: 'progress', ...progress })
        })
        send({ type: 'result', summary: result.summary, rows: result.rows })
      } catch (err) {
        console.error('[sales-stats]', err)
        send({ type: 'error', error: 'Failed to load sales statistics' })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(body, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  })
}
