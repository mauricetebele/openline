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

// A return whose carrier estimate is in the past but that hasn't been marked
// delivered is folded into "today" (still expected imminently) — BUT only within
// this grace window. Beyond it, the tracking has gone cold (UPS/FedEx purge
// tracking after ~120 days) and the record is stale/lost, not inbound, so it is
// excluded from the forecast rather than piling onto today.
const OVERDUE_GRACE_DAYS = 10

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
  processed: boolean   // a returns-staff Process Returns record exists for this tracking #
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
  const horizonEnd = todayUtc + days * DAY_MS           // exclusive upper bound
  const overdueFloor = todayUtc - OVERDUE_GRACE_DAYS * DAY_MS // inclusive lower bound

  // Inbound = has a tracking number, not yet physically delivered, and has an
  // estimated delivery date between the overdue grace floor and the horizon end.
  // Recently-overdue (past estimate, still not delivered) are kept and folded
  // into day 0; anything older than the grace window is stale tracking and
  // excluded entirely.
  const rows = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      deliveredAt: null,
      estimatedDelivery: { gte: new Date(overdueFloor), lt: new Date(horizonEnd) },
    },
    select: {
      id: true, orderId: true, title: true, sku: true, asin: true,
      returnReason: true, trackingNumber: true, returnCarrier: true,
      carrierStatus: true, estimatedDelivery: true,
      returnValue: true, orderAmount: true,
    },
    orderBy: { estimatedDelivery: 'asc' },
  })

  // Which of these tracking numbers have already been logged by returns staff in
  // Process Returns (completed, non-draft records)? Case-insensitive match.
  const trackings = Array.from(new Set(rows.map(r => r.trackingNumber).filter((t): t is string => !!t)))
  let processedTrackings = new Set<string>()
  if (trackings.length) {
    const pr = await prisma.processReturn.findMany({
      where: {
        completed: true,
        OR: trackings.map(t => ({ trackingNumber: { equals: t, mode: 'insensitive' as const } })),
      },
      select: { trackingNumber: true },
    })
    processedTrackings = new Set(pr.map(p => p.trackingNumber.trim().toUpperCase()))
  }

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
      processed: tn ? processedTrackings.has(tn.trim().toUpperCase()) : false,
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
  // estimates — but only ones that could actually appear on the forecast:
  // either never tracked yet (no estimate) or with an estimate inside the
  // overdue-grace..horizon window. Returns whose estimate is long past are stale
  // (carrier purged the tracking) and would just waste the carrier-API budget.
  const refreshFloor = new Date(utcMidnight(new Date()) - OVERDUE_GRACE_DAYS * DAY_MS)
  const candidates = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      deliveredAt: null,
      OR: [{ carrierStatus: null }, { carrierStatus: { not: { contains: 'delivered', mode: 'insensitive' } } }],
      AND: [{ OR: [{ estimatedDelivery: null }, { estimatedDelivery: { gte: refreshFloor } }] }],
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
