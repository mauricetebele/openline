/**
 * GET /api/amazon-refunds?tab=not_reviewed|flagged|validated[&q=<order # or $ amount>]
 * Returns the refund-review rows for a tab (or, with q, matches across all tabs)
 * plus per-tab counts.
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma, SerialEventType } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

// serial_history events that mean a sold unit was RECEIVED BACK into inventory on
// a customer return. Same signal the MFN Returns Forecast uses, so the "units
// received on a return" count matches across pages. A return can be received
// this way without a MarketplaceRMA record or a Process Returns entry.
const RETURN_RECEIPT_EVENTS: SerialEventType[] = [
  SerialEventType.MP_RMA_RETURN,
  SerialEventType.FBA_RETURN,
  SerialEventType.WHOLESALE_RMA_RETURN,
  SerialEventType.LEGACY_RMA_RECEIPT,
]

const TAB_STATUS: Record<string, string> = {
  not_reviewed: 'NOT_REVIEWED',
  flagged: 'FLAGGED',
  validated: 'VALIDATED',
}

// Search by Order # (partial match) or dollar amount. An amount like "$1,234.50"
// or "-45.99" matches Net Cost to Us or Refunded to Buyer, ignoring sign.
function searchWhere(q: string): Prisma.AmazonRefundReviewWhereInput {
  const or: Prisma.AmazonRefundReviewWhereInput[] = [
    { orderId: { contains: q, mode: 'insensitive' } },
  ]
  const num = q.replace(/[$,\s]/g, '')
  if (/^-?(\d+\.?\d*|\.\d+)$/.test(num)) {
    const abs = Math.abs(Number(num))
    const vals = [abs, -abs]
    or.push({ amount: { in: vals } }, { buyerRefundAmount: { in: vals } })
  }
  return { OR: or }
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const tab = req.nextUrl.searchParams.get('tab')?.toLowerCase() ?? 'not_reviewed'
  const status = TAB_STATUS[tab] ?? 'NOT_REVIEWED'
  const q = req.nextUrl.searchParams.get('q')?.trim() ?? ''

  const [rows, counts] = await Promise.all([
    prisma.amazonRefundReview.findMany({
      // A search spans every tab; otherwise just this tab's status.
      where: q ? searchWhere(q) : { status },
      // Validated tab: most-recently-validated first. Other tabs: newest posted.
      orderBy: status === 'VALIDATED'
        ? [{ validatedAt: { sort: 'desc', nulls: 'last' } }, { postedDate: 'desc' }]
        : { postedDate: 'desc' },
      take: 2000,
    }),
    prisma.amazonRefundReview.groupBy({ by: ['status'], _count: { _all: true } }),
  ])

  const countMap: Record<string, number> = { NOT_REVIEWED: 0, FLAGGED: 0, VALIDATED: 0 }
  for (const c of counts) countMap[c.status] = c._count._all

  // Resolve FBA vs MFN + per-order return/refund stats.
  const orderIds = Array.from(new Set(rows.map(r => r.orderId).filter((o): o is string => !!o)))
  const orders = orderIds.length > 0
    ? await prisma.order.findMany({
        where: { amazonOrderId: { in: orderIds }, orderSource: 'amazon' },
        select: {
          id: true, amazonOrderId: true, fulfillmentChannel: true,
          items: { select: { quantityOrdered: true } },
        },
      })
    : []

  // Units received back into inventory on a return, per order — counted from
  // serial_history return-receipt events on serials sold under the order (keyed
  // by the order's internal id). Matches the MFN Returns Forecast's definition.
  const internalToAmazon = new Map(orders.map(o => [o.id, o.amazonOrderId!]))
  const receivedByOrder = new Map<string, Set<string>>() // amazonOrderId → received serial ids
  if (orders.length > 0) {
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

  // Seller-initiated refunds issued via our system, summed per Amazon order
  // (exclude rejected ones so the total reflects refunds that actually went out).
  const issued = orderIds.length > 0
    ? await prisma.amazonRefundIssued.groupBy({
        by: ['amazonOrderId'],
        where: { amazonOrderId: { in: orderIds }, feedStatus: { notIn: ['ERROR', 'FATAL', 'CANCELLED'] } },
        _sum: { amount: true },
      })
    : []
  const sellerRefundByOrder = new Map(issued.map(i => [i.amazonOrderId, Number(i._sum.amount ?? 0)]))

  // Amazon FBA reimbursements (cash) received on these orders, summed per order —
  // shown in the "Amazon RMS" column so you can see when Amazon paid us back.
  const reimbursements = orderIds.length > 0
    ? await prisma.fbaReimbursement.groupBy({
        by: ['orderId'],
        where: { orderId: { in: orderIds } },
        _sum: { amountTotal: true },
      })
    : []
  const reimbursementByOrder = new Map(
    reimbursements
      .filter(x => x.orderId)
      .map(x => [x.orderId as string, Number(x._sum.amountTotal ?? 0)]),
  )

  // Refund reason, most specific source first: Amazon MFN returns report →
  // FBA customer returns report → reason chosen when we issued the refund ourselves.
  // Newest record per order wins (rows are ordered newest first; first set sticks).
  const [mfnReasons, fbaReasons, issuedReasons] = orderIds.length > 0
    ? await Promise.all([
        prisma.mFNReturn.findMany({
          where: { orderId: { in: orderIds }, returnReason: { not: null } },
          select: { orderId: true, returnReason: true },
          orderBy: { returnDate: { sort: 'desc', nulls: 'last' } },
        }),
        prisma.fbaReturn.findMany({
          where: { orderId: { in: orderIds }, reason: { not: null } },
          select: { orderId: true, reason: true },
          orderBy: { returnDate: { sort: 'desc', nulls: 'last' } },
        }),
        prisma.amazonRefundIssued.findMany({
          where: { amazonOrderId: { in: orderIds }, feedStatus: { notIn: ['ERROR', 'FATAL', 'CANCELLED'] } },
          select: { amazonOrderId: true, reason: true },
          orderBy: { createdAt: 'desc' },
        }),
      ])
    : [[], [], []]
  const reasonByOrder = new Map<string, { code: string; source: string }>()
  const addReason = (orderId: string, code: string | null, source: string) => {
    if (code && !reasonByOrder.has(orderId)) reasonByOrder.set(orderId, { code, source })
  }
  for (const m of mfnReasons) addReason(m.orderId, m.returnReason, 'Amazon MFN returns report')
  for (const f of fbaReasons) addReason(f.orderId, f.reason, 'Amazon FBA customer returns report')
  for (const i of issuedReasons) addReason(i.amazonOrderId, i.reason, 'Issued from OpenLine')

  interface OrderStat { channel: 'MFN' | 'FBA' | null; unitsSold: number; unitsReceived: number }
  const statByOrder = new Map<string, OrderStat>()
  for (const o of orders) {
    const channel = o.fulfillmentChannel === 'AFN' ? 'FBA' : o.fulfillmentChannel === 'MFN' ? 'MFN' : null
    const unitsSold = o.items.reduce((s, it) => s + (it.quantityOrdered ?? 0), 0)
    const received = receivedByOrder.get(o.amazonOrderId)?.size ?? 0
    const unitsReceived = unitsSold > 0 ? Math.min(unitsSold, received) : received
    statByOrder.set(o.amazonOrderId, { channel, unitsSold, unitsReceived })
  }

  return NextResponse.json({
    rows: rows.map(r => {
      const stat = r.orderId ? statByOrder.get(r.orderId) : undefined
      const channel = stat?.channel ?? null
      const isMfn = channel === 'MFN'
      const reason = r.orderId ? reasonByOrder.get(r.orderId) : undefined
      return {
        ...r,
        amount: Number(r.amount),
        buyerRefundAmount: r.buyerRefundAmount != null ? Number(r.buyerRefundAmount) : null,
        refundReason: reason?.code ?? null,
        refundReasonSource: reason?.source ?? null,
        channel,
        // MFN only: total of our seller-initiated refunds on this order.
        sellerRefundTotal: isMfn ? (sellerRefundByOrder.get(r.orderId ?? '') ?? 0) : null,
        // MFN only: units received back on a return vs units sold.
        merchReturn: isMfn && stat && stat.unitsSold > 0
          ? { received: stat.unitsReceived, sold: stat.unitsSold }
          : null,
        // Amazon reimbursement total on this order (FBA only; null otherwise).
        amazonReimbursement: channel === 'FBA' ? (reimbursementByOrder.get(r.orderId ?? '') ?? null) : null,
      }
    }),
    counts: { notReviewed: countMap.NOT_REVIEWED, flagged: countMap.FLAGGED, validated: countMap.VALIDATED },
  })
}
