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
import { Prisma, SerialEventType } from '@prisma/client'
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

// serial_history events that mean a sold unit was RECEIVED BACK into inventory on
// a customer return (independent of whether it was logged in Process Returns).
// Excludes REPAIR_RETURNED (from repair) and VENDOR_RMA_SHIPPED (outbound).
const RETURN_RECEIPT_EVENTS: SerialEventType[] = [
  SerialEventType.MP_RMA_RETURN,
  SerialEventType.FBA_RETURN,
  SerialEventType.WHOLESALE_RMA_RETURN,
  SerialEventType.LEGACY_RMA_RECEIPT,
]

interface ForecastReturn {
  id: string
  orderId: string
  item: string | null
  reason: string | null
  buyerComment: string | null   // buyer's return note parsed from return-notification emails
  trackingNumber: string | null
  trackingUrl: string | null
  carrier: string | null
  trackingStatus: string | null
  tenderedAt: string | null   // first real carrier scan (label creation excluded)
  estimatedDelivery: string | null
  value: number | null
  isOverdue: boolean
  processed: boolean       // a returns-staff Process Returns record exists for this tracking #
  unitsReturned: number    // units from the order received back into inventory on a return
  unitsOrdered: number     // total units on the original order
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

async function buildForecast(days: number, offset: number): Promise<{ generatedAt: string; todayDate: string; offset: number; days: ForecastDay[]; totalInbound: number }> {
  const todayUtc = utcMidnight(new Date())
  const windowStart = todayUtc + offset * DAY_MS // inclusive lower bound; offset is a per-DAY shift
  const windowEnd = windowStart + days * DAY_MS  // exclusive upper bound (window stays `days` wide)
  const isCurrent = offset === 0
  // If the window reaches into the past at all, pull already-delivered returns
  // too — past days should show what actually landed (retrospective), while
  // today/future days show only inbound (not-yet-delivered) returns. That
  // delivered-vs-inbound decision is made per day in the bucket loop below.
  const includesPast = windowStart < todayUtc

  // For the current window we also pull recently-overdue (past estimate, not
  // delivered) returns and fold them into day 0; older than the grace window is
  // stale tracking and excluded. Other windows use their literal date range.
  const queryFloor = isCurrent ? todayUtc - OVERDUE_GRACE_DAYS * DAY_MS : windowStart

  // Delivered returns carry NO estimated-delivery date (carriers drop the ETA
  // once delivered), so a forecast that buckets purely on estimatedDelivery can
  // never show what actually landed. Bucket on the "effective landing date":
  // deliveredAt when delivered, else estimatedDelivery. In-transit returns match
  // on their estimate; delivered returns match on their real delivery date (only
  // pulled when the window reaches into the past).
  const estCond = { deliveredAt: null, estimatedDelivery: { gte: new Date(queryFloor), lt: new Date(windowEnd) } }
  const delCond = { deliveredAt: { gte: new Date(windowStart), lt: new Date(windowEnd) } }
  const rows = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      OR: includesPast ? [delCond, estCond] : [estCond],
    },
    select: {
      id: true, orderId: true, title: true, sku: true, asin: true,
      returnReason: true, buyerComment: true, trackingNumber: true, returnCarrier: true,
      carrierStatus: true, estimatedDelivery: true, deliveredAt: true, tenderedAt: true,
      returnValue: true, orderAmount: true, quantity: true, orderQuantity: true,
    },
    orderBy: { estimatedDelivery: 'asc' },
  })

  // Which of these tracking numbers have already been logged by returns staff in
  // Process Returns (completed, non-draft records)? Case-insensitive match.
  const trackings = Array.from(new Set(rows.map(r => r.trackingNumber).filter((t): t is string => !!t)))
  const processedTrackings = new Set<string>()
  if (trackings.length) {
    const pr = await prisma.processReturn.findMany({
      where: {
        completed: true,
        OR: trackings.map(t => ({ trackingNumber: { equals: t, mode: 'insensitive' as const } })),
      },
      select: { trackingNumber: true },
    })
    for (const p of pr) processedTrackings.add(p.trackingNumber.trim().toUpperCase())
  }

  // How many units from each order have been RECEIVED BACK into inventory on a
  // return? A return-receipt serial_history event on a serial sold under the
  // order (keyed by the order's internal id) counts one unit received.
  const amazonOrderIds = Array.from(new Set(rows.map(r => r.orderId)))
  const receivedByOrder = new Map<string, Set<string>>() // amazonOrderId → set of received serial ids
  if (amazonOrderIds.length) {
    const orders = await prisma.order.findMany({
      where: { amazonOrderId: { in: amazonOrderIds }, orderSource: 'amazon' },
      select: { id: true, amazonOrderId: true },
    })
    const internalToAmazon = new Map(orders.map(o => [o.id, o.amazonOrderId!]))
    if (orders.length) {
      const recs = await prisma.serialHistory.findMany({
        where: { orderId: { in: orders.map(o => o.id) }, eventType: { in: RETURN_RECEIPT_EVENTS } },
        select: { orderId: true, inventorySerialId: true },
      })
      for (const rec of recs) {
        const amz = rec.orderId ? internalToAmazon.get(rec.orderId) : null
        if (!amz || !rec.inventorySerialId) continue
        if (!receivedByOrder.has(amz)) receivedByOrder.set(amz, new Set())
        receivedByOrder.get(amz)!.add(rec.inventorySerialId)
      }
    }
  }

  const buckets: ForecastDay[] = Array.from({ length: days }, (_, i) => ({
    date: new Date(windowStart + i * DAY_MS).toISOString().slice(0, 10),
    dayIndex: i,
    count: 0,
    totalValue: 0,
    overdueCount: 0,
    returns: [],
  }))

  const todayDate = new Date(todayUtc)
  for (const r of rows) {
    // Effective landing date: when it was delivered, else when it's estimated to.
    // "Out for delivery" means it's arriving TODAY regardless of the carrier's
    // committed date (carriers often show OFD ahead of the scheduled date).
    const outForDelivery = !r.deliveredAt && (r.carrierStatus ?? '').toLowerCase().includes('out for delivery')
    const eff = r.deliveredAt ?? (outForDelivery ? todayDate : r.estimatedDelivery)
    if (!eff) continue
    let idx = Math.floor((utcMidnight(eff) - windowStart) / DAY_MS)
    // In the current window, overdue-but-undelivered (estimate before today) are
    // folded into day 0. Anywhere else a sub-zero index is out of the window.
    if (idx < 0) {
      if (isCurrent) idx = 0
      else continue
    }
    if (idx >= days) continue
    // Delivered returns only belong on PAST days (what actually landed). On
    // today/future buckets they're done — don't clutter the inbound forecast.
    const bucketDay = windowStart + idx * DAY_MS
    if (r.deliveredAt && bucketDay >= todayUtc) continue
    const tn = r.trackingNumber
    const key = tn ? tn.trim().toUpperCase() : null
    const carrier = r.returnCarrier || (tn ? detectCarrier(tn) : null)
    const val = returnValue(r)
    const isOverdue = !r.deliveredAt && !!r.estimatedDelivery && utcMidnight(r.estimatedDelivery) < todayUtc
    const unitsOrdered = r.orderQuantity ?? r.quantity ?? 1
    const unitsReturned = Math.min(unitsOrdered, receivedByOrder.get(r.orderId)?.size ?? 0)
    buckets[idx].returns.push({
      id: r.id,
      orderId: r.orderId,
      item: itemLabel(r),
      reason: r.returnReason,
      buyerComment: r.buyerComment,
      trackingNumber: tn,
      trackingUrl: tn ? trackingUrl(tn) : null,
      carrier: carrier && carrier !== 'UNKNOWN' ? carrier : null,
      trackingStatus: r.deliveredAt ? (r.carrierStatus ?? 'Delivered') : r.carrierStatus,
      tenderedAt: r.tenderedAt ? r.tenderedAt.toISOString() : null,
      estimatedDelivery: eff.toISOString(),
      value: val,
      isOverdue,
      processed: key ? processedTrackings.has(key) : false,
      unitsReturned,
      unitsOrdered,
    })
    buckets[idx].count += 1
    if (val != null) buckets[idx].totalValue += val
    if (isOverdue) buckets[idx].overdueCount += 1
  }

  return {
    generatedAt: new Date().toISOString(),
    todayDate: new Date(todayUtc).toISOString().slice(0, 10),
    offset,
    days: buckets,
    totalInbound: rows.length,
  }
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const days = Math.min(60, Math.max(1, Number(req.nextUrl.searchParams.get('days') ?? '7')))
  const offset = Math.min(400, Math.max(-400, Math.trunc(Number(req.nextUrl.searchParams.get('offset') ?? '0')) || 0))
  try {
    return NextResponse.json(await buildForecast(days, offset))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to build forecast' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await req.json().catch(() => ({}))) as { days?: number; offset?: number }
  const days = Math.min(60, Math.max(1, Number(body.days ?? 7)))
  const offset = Math.min(400, Math.max(-400, Math.trunc(Number(body.offset ?? 0)) || 0))

  // Refresh plan, in priority order so the returns the user is actually looking
  // at always get re-pulled first (a batch of brand-new never-tracked returns
  // must never crowd out the overdue package on screen):
  //   Phase A — every not-delivered return that falls inside the viewed window
  //             (overdue-grace floor .. horizon), soonest/overdue first.
  //   Phase B — if budget remains, recently-shipped returns that have no
  //             estimate yet, to discover their first delivery date.
  const BATCH = 80
  const todayUtc = utcMidnight(new Date())
  const windowStart = todayUtc + offset * DAY_MS
  const windowEnd = windowStart + days * DAY_MS
  const floor = offset === 0 ? todayUtc - OVERDUE_GRACE_DAYS * DAY_MS : windowStart

  const phaseA = await prisma.mFNReturn.findMany({
    where: {
      trackingNumber: { not: null },
      deliveredAt: null,
      estimatedDelivery: { gte: new Date(floor), lt: new Date(windowEnd) },
    },
    select: { id: true, trackingNumber: true },
    orderBy: { estimatedDelivery: 'asc' },
    take: BATCH,
  })

  const candidates = [...phaseA]
  if (candidates.length < BATCH) {
    const thirtyAgo = new Date(todayUtc - 30 * DAY_MS)
    const phaseB = await prisma.mFNReturn.findMany({
      where: {
        trackingNumber: { not: null },
        deliveredAt: null,
        estimatedDelivery: null,
        OR: [{ importedAt: { gte: thirtyAgo } }, { tenderedAt: { gte: thirtyAgo } }],
      },
      select: { id: true, trackingNumber: true },
      orderBy: [{ trackingUpdatedAt: { sort: 'asc', nulls: 'first' } }],
      take: BATCH - candidates.length,
    })
    candidates.push(...phaseB)
  }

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
    const forecast = await buildForecast(days, offset)
    return NextResponse.json({ ...forecast, refreshed, failed, candidates: candidates.length })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Failed to build forecast' }, { status: 500 })
  }
}
