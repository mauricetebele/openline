/**
 * MFN Returns Forecast
 *
 * GET  /api/returns/forecast?days=7
 *   Groups inbound (not-yet-delivered) MFN returns by their carrier-estimated
 *   delivery date over the next N days (default 7). The expected-delivery dates
 *   come from UPS/FedEx tracking, refreshed by the daily sync-mfn-returns cron
 *   and the POST handler below. Anything estimated for today-or-earlier but not
 *   yet delivered (overdue in transit) is folded into day 0 ("today").
 *
 * POST /api/returns/forecast   { days?: number }
 *   Re-tracks the stalest inbound returns via the live carrier API first
 *   (persisting carrierStatus / estimatedDelivery / deliveredAt), then returns
 *   the freshly-recomputed forecast.
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { getCarrierStatus, detectCarrier, trackingUrl } from '@/lib/ups-tracking'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const DAY_MS = 86_400_000

interface ForecastReturn {
  id: string
  orderId: string
  item: string | null
  reason: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  carrier: string | null
  trackingStatus: string | null
  estimatedDelivery: string | null
  value: number | null
  isOverdue: boolean
}

interface ForecastDay {
  date: string            // UTC calendar date YYYY-MM-DD
  dayIndex: number        // 0 = today
  count: number
  totalValue: number
  overdueCount: number
  returns: ForecastReturn[]
}

function utcMidnight(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

function itemLabel(r: { title: string | null; sku: string | null; asin: string | null }): string | null {
  return r.title || r.sku || r.asin || null
}

function returnValue(r: { returnValue: Prisma.Decimal | null; orderAmount: Prisma.Decimal | null }): number | null {
  const v = r.returnValue ?? r.orderAmount
  return v == null ? null : Number(v)
}

async function buildForecast(days: number): Promise<{ generatedAt: string; days: ForecastDay[]; totalInbound: number }> {
  const todayUtc = utcMidnight(new Date())
  const horizonEnd = todayUtc + days * DAY_MS // exclusive upper bound

  // Inbound = has a tracking number, not yet physically delivered, and has an
  // estimated delivery date earlier than the horizon end. We pull overdue (past
  // estimate, still not delivered) too and fold them into day 0.
  const rows = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      deliveredAt: null,
      estimatedDelivery: { not: null, lt: new Date(horizonEnd) },
    },
    select: {
      id: true, orderId: true, title: true, sku: true, asin: true,
      returnReason: true, trackingNumber: true, returnCarrier: true,
      carrierStatus: true, estimatedDelivery: true,
      returnValue: true, orderAmount: true,
    },
    orderBy: { estimatedDelivery: 'asc' },
  })

  const buckets: ForecastDay[] = Array.from({ length: days }, (_, i) => ({
    date: new Date(todayUtc + i * DAY_MS).toISOString().slice(0, 10),
    dayIndex: i,
    count: 0,
    totalValue: 0,
    overdueCount: 0,
    returns: [],
  }))

  for (const r of rows) {
    const ed = r.estimatedDelivery!
    let idx = Math.floor((utcMidnight(ed) - todayUtc) / DAY_MS)
    const isOverdue = idx < 0
    if (idx < 0) idx = 0            // overdue-but-in-transit → expected today
    if (idx >= days) continue
    const tn = r.trackingNumber
    const carrier = r.returnCarrier || (tn ? detectCarrier(tn) : null)
    const val = returnValue(r)
    buckets[idx].returns.push({
      id: r.id,
      orderId: r.orderId,
      item: itemLabel(r),
      reason: r.returnReason,
      trackingNumber: tn,
      trackingUrl: tn ? trackingUrl(tn) : null,
      carrier: carrier && carrier !== 'UNKNOWN' ? carrier : null,
      trackingStatus: r.carrierStatus,
      estimatedDelivery: ed.toISOString(),
      value: val,
      isOverdue,
    })
    buckets[idx].count += 1
    if (val != null) buckets[idx].totalValue += val
    if (isOverdue) buckets[idx].overdueCount += 1
  }

  return {
    generatedAt: new Date().toISOString(),
    days: buckets,
    totalInbound: rows.length,
  }
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const days = Math.min(14, Math.max(1, Number(req.nextUrl.searchParams.get('days') ?? '7')))
  try {
    return NextResponse.json(await buildForecast(days))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to build forecast' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await req.json().catch(() => ({}))) as { days?: number }
  const days = Math.min(14, Math.max(1, Number(body.days ?? 7)))

  // Refresh the stalest inbound returns so the forecast reflects live carrier
  // estimates. Cap the batch so one request never hammers the carrier API.
  const candidates = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      deliveredAt: null,
      OR: [{ carrierStatus: null }, { carrierStatus: { not: { contains: 'delivered', mode: 'insensitive' } } }],
    },
    select: { id: true, trackingNumber: true },
    orderBy: [{ trackingUpdatedAt: { sort: 'asc', nulls: 'first' } }],
    take: 80,
  })

  let refreshed = 0
  let failed = 0
  const CONCURRENCY = 5
  let running = 0
  const queue: (() => void)[] = []
  const acquire = async () => { if (running >= CONCURRENCY) await new Promise<void>(r => queue.push(r)); running++ }
  const release = () => { running--; const n = queue.shift(); if (n) n() }

  await Promise.allSettled(candidates.map(async (c) => {
    await acquire()
    try {
      const res = await getCarrierStatus(c.trackingNumber!)
      await prisma.mFNReturn.update({
        where: { id: c.id },
        data: {
          carrierStatus: res.status,
          deliveredAt: res.deliveredAt,
          estimatedDelivery: res.estimatedDelivery,
          ...(res.shippedAt ? { tenderedAt: res.shippedAt } : {}),
          trackingUpdatedAt: new Date(),
        },
      })
      refreshed++
    } catch {
      failed++
    } finally {
      release()
    }
  }))

  try {
    const forecast = await buildForecast(days)
    return NextResponse.json({ ...forecast, refreshed, failed, candidates: candidates.length })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to build forecast' }, { status: 500 })
  }
}
