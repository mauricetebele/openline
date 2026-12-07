/**
 * GET /api/marketplace-skus/qty-breakdown
 *
 * Returns the quantity breakdown for all mapped MSKUs with syncQty enabled:
 *   - onHand: true on-hand (InventoryItem.qty + active reservations)
 *   - reserved: qty reserved for unshipped orders
 *   - pendingOrders / pendingPayment: unprocessed Amazon MFN order qty across the
 *     whole product+grade group (so Back Market SKUs show it too — the push deducts it)
 *   - available: max(0, onHand - pendingOrders - pendingPayment - wholesale)
 *     + max(0, inbound - all grid pending - amazonPending)
 *   - groupSize: how many active-push SKUs share this product+grade
 *   - splitPct: this SKU's effective split percentage
 *   - pushing: qty after split + maxQty cap
 */
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { splitQtyForGroup } from '@/app/api/marketplace-skus/push-qty/route'
import { getReconciledFgOnHand } from '@/lib/fg-onhand'
import { getAlmostHereInbound, netPresellInbound } from '@/lib/inbound-onorder'
import { getGridPendingUnits } from '@/lib/pending-grid-orders'

export const dynamic = 'force-dynamic'

export interface QtyBreakdown {
  mskuId: string
  onHand: number
  readyForSale: number
  avgUnitCost: number | null // avg unit cost (COGS) of in-stock FG units
  avgCostCode: number | null // avg cost-code amount of in-stock FG units
  reserved: number
  pendingOrders: number
  pendingPayment: number
  inbound: number // presell qty from "Almost Here" POs (already %-weighted), before pending netting
  inboundPendingDeduct: number // all grid-Pending units for this product+grade (shown when presell inbound > 0)
  inboundAmazonPendingDeduct: number // Amazon MFN pending also taken off presell (same qty as the on-hand deduction)
  available: number
  maxQty: number | null
  pushing: number
  lowStockBuffer: boolean
  groupSize: number
  splitPct: number
  isDefaultSku: boolean
}

function pgKey(productId: string, gradeId: string | null | undefined): string {
  return `${productId}:${gradeId ?? ''}`
}

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const mskus = await prisma.productGradeMarketplaceSku.findMany({
    where: { syncQty: true },
    select: {
      id: true,
      productId: true,
      gradeId: true,
      marketplace: true,
      sellerSku: true,
      maxQty: true,
      isDefaultSku: true,
      seeSaw: true,
      seeSawActive: true,
      simulList: true,
      createdAt: true,
    },
  })

  if (mskus.length === 0) {
    return NextResponse.json({ data: [] })
  }

  // Finished-goods on-hand per product+grade — serial-truth (live IN_STOCK count net
  // of hard reserves) for serializable products, counter for non-serializable, so
  // ghost inventory can't inflate the pushed/available quantities.
  const productIds = Array.from(new Set(mskus.map(m => m.productId)))
  const invMap = await getReconciledFgOnHand(productIds)

  // Presell inbound per product+grade from "Almost Here" POs (already %-weighted).
  // Same key format as invMap (`${productId}:${gradeId ?? ''}`), so no remap needed.
  const inboundMap = await getAlmostHereInbound(productIds)

  // Average landed cost (unit cost + cost-code amount) of IN_STOCK finished-goods
  // serials, per product+grade. Cost comes from the serial's PO line (fallback to the
  // serial's own unitCost for migrated/direct receives).
  const avgCostRows = await prisma.$queryRaw<{ productId: string; gradeId: string | null; avgUnitCost: number; avgCostCode: number }[]>`
    SELECT s."productId", s."gradeId",
      AVG(COALESCE(pol."unitCost", s."unitCost", 0))::float8 AS "avgUnitCost",
      AVG(COALESCE(cc.amount, 0))::float8 AS "avgCostCode"
    FROM inventory_serials s
    JOIN locations loc ON loc.id = s."locationId" AND loc."isFinishedGoods" = true
    LEFT JOIN po_receipt_lines prl ON prl.id = s."receiptLineId"
    LEFT JOIN purchase_order_lines pol ON pol.id = prl."purchaseOrderLineId"
    LEFT JOIN cost_codes cc ON cc.id = pol."costCodeId"
    WHERE s.status = 'IN_STOCK'
    GROUP BY s."productId", s."gradeId"
  `
  const avgUnitCostMap = new Map<string, number>()
  const avgCostCodeMap = new Map<string, number>()
  for (const r of avgCostRows) {
    avgUnitCostMap.set(pgKey(r.productId, r.gradeId), r.avgUnitCost)
    avgCostCodeMap.set(pgKey(r.productId, r.gradeId), r.avgCostCode)
  }

  // Fallback for non-serialized products: latest PO-line cost + its cost code.
  const fallbackCostRows = await prisma.$queryRaw<{ productId: string; gradeId: string | null; unitCost: number; costCodeAmount: number | null }[]>`
    SELECT DISTINCT ON (pol."productId", pol."gradeId")
      pol."productId", pol."gradeId", pol."unitCost"::float8 AS "unitCost", cc.amount::float8 AS "costCodeAmount"
    FROM purchase_order_lines pol
    LEFT JOIN cost_codes cc ON cc.id = pol."costCodeId"
    ORDER BY pol."productId", pol."gradeId", pol."createdAt" DESC
  `
  const fbUnitCostMap = new Map<string, number>()
  const fbCostCodeMap = new Map<string, number>()
  for (const r of fallbackCostRows) {
    fbUnitCostMap.set(pgKey(r.productId, r.gradeId), r.unitCost)
    fbCostCodeMap.set(pgKey(r.productId, r.gradeId), r.costCodeAmount ?? 0)
  }

  // Batch: reservations grouped by productId + gradeId
  const resGroups = await prisma.orderInventoryReservation.groupBy({
    by: ['productId', 'gradeId'],
    _sum: { qtyReserved: true },
  })
  const resMap = new Map<string, number>()
  for (const g of resGroups) {
    resMap.set(pgKey(g.productId, g.gradeId), g._sum.qtyReserved ?? 0)
  }

  // Batch: wholesale soft reservations (qty NOT decremented in inventoryItem.qty)
  const wholesaleGroups = await prisma.salesOrderInventoryReservation.groupBy({
    by: ['productId', 'gradeId'],
    where: {
      location: { isFinishedGoods: true },
      salesOrder: { fulfillmentStatus: { in: ['PROCESSING'] } },
    },
    _sum: { qtyReserved: true },
  })
  const wholesaleMap = new Map<string, number>()
  for (const g of wholesaleGroups) {
    wholesaleMap.set(pgKey(g.productId, g.gradeId), g._sum.qtyReserved ?? 0)
  }

  // Batch: pending Amazon MFN order items
  const amazonSkus = mskus
    .filter(m => m.marketplace === 'amazon')
    .map(m => m.sellerSku)

  const pendingMap = new Map<string, number>()
  const pendingPaymentMap = new Map<string, number>()
  if (amazonSkus.length > 0) {
    const pendingItems = await prisma.orderItem.findMany({
      where: {
        sellerSku: { in: amazonSkus },
        order: {
          fulfillmentChannel: 'MFN',
          orderSource: 'amazon',
          workflowStatus: 'PENDING',
        },
      },
      select: { sellerSku: true, quantityOrdered: true, quantityShipped: true, order: { select: { orderStatus: true } } },
    })
    for (const item of pendingItems) {
      const pending = item.quantityOrdered - item.quantityShipped
      if (!item.sellerSku) continue
      if (item.order.orderStatus === 'Pending') {
        pendingPaymentMap.set(item.sellerSku, (pendingPaymentMap.get(item.sellerSku) ?? 0) + pending)
      } else {
        pendingMap.set(item.sellerSku, (pendingMap.get(item.sellerSku) ?? 0) + pending)
      }
    }
  }

  // Every Pending-tab unit (paid Amazon MFN, Back Market, accessorial, wholesale
  // PENDING) — subtracted in full from presell inbound. Same key as inboundMap.
  const gridPendingMap = inboundMap.size > 0
    ? await getGridPendingUnits(productIds)
    : new Map<string, number>()

  // Group MSKUs by (productId, gradeId) for split calculation
  const groups = new Map<string, typeof mskus>()
  for (const msku of mskus) {
    const key = pgKey(msku.productId, msku.gradeId)
    const group = groups.get(key)
    if (group) group.push(msku)
    else groups.set(key, [msku])
  }

  // Pending Amazon qty per group, split by kind. The push deducts these from the
  // whole product+grade group, so every SKU in the group (incl. Back Market) shows them.
  const groupPendingOrdersMap = new Map<string, number>()
  const groupPendingPaymentMap = new Map<string, number>()
  groups.forEach((group, key) => {
    let orders = 0
    let payment = 0
    for (const m of group) {
      if (m.marketplace !== 'amazon') continue
      orders += pendingMap.get(m.sellerSku) ?? 0
      payment += pendingPaymentMap.get(m.sellerSku) ?? 0
    }
    groupPendingOrdersMap.set(key, orders)
    groupPendingPaymentMap.set(key, payment)
  })

  // Assemble results with group-aware split
  const results: QtyBreakdown[] = mskus.map(msku => {
    const key = pgKey(msku.productId, msku.gradeId)
    const group = groups.get(key) ?? [msku]
    const groupSize = group.length

    const availableInInventory = invMap.get(key) ?? 0
    const hardReserved = resMap.get(key) ?? 0
    const wholesaleReserved = wholesaleMap.get(key) ?? 0
    const onHand = availableInInventory + hardReserved
    const reserved = hardReserved + wholesaleReserved
    // Group-level Amazon pending (what the push actually deducts), shown on every SKU
    const pendingOrders = groupPendingOrdersMap.get(key) ?? 0
    const pendingPayment = groupPendingPaymentMap.get(key) ?? 0
    const inbound = inboundMap.get(key) ?? 0
    // Same netting as the push (computeGroupAvailable). amazonPending is the
    // on-hand Amazon deduction (paid + pending-payment) and is subtracted
    // from presell again.
    const gridPending = gridPendingMap.get(key) ?? 0
    const amazonPending = pendingOrders + pendingPayment
    const netInbound = netPresellInbound({ inbound, gridPending, amazonPending })
    const inboundPendingDeduct = inbound > 0 ? gridPending : 0
    const inboundAmazonPendingDeduct = inbound > 0 ? amazonPending : 0
    const groupAvailable = Math.max(0, availableInInventory - pendingOrders - pendingPayment - wholesaleReserved) + netInbound
    const available = groupAvailable

    // Which SKU receives the single last-unit buffer allocation:
    //   Last Unit Lean → that SKU; else SEE-SAW → the currently-active side
    //   (or first participant); else legacy earliest-created.
    const leanIdx = group.findIndex(m => m.isDefaultSku)
    let bufferIdx: number
    if (leanIdx >= 0) {
      bufferIdx = leanIdx
    } else if (group.some(m => m.seeSaw)) {
      const activeIdx = group.findIndex(m => m.seeSaw && m.seeSawActive)
      bufferIdx = activeIdx >= 0 ? activeIdx : group.findIndex(m => m.seeSaw)
    } else {
      bufferIdx = group.reduce((best, m, i) => (m.createdAt < group[best].createdAt ? i : best), 0)
    }
    const myIdx = group.indexOf(msku)

    // Group-level low-stock buffer. SIMUL-LIST lists the last unit on every
    // marketplace (1 each); otherwise only the chosen recipient gets it.
    const lowStockBuffer = groupAvailable > 0 && groupAvailable <= 3
    const groupSimul = group.some(m => m.simulList)
    let pushing: number
    if (lowStockBuffer) {
      const allocated = groupSimul ? 1 : (myIdx === bufferIdx ? 1 : 0)
      pushing = msku.maxQty != null ? Math.min(allocated, msku.maxQty) : allocated
    } else {
      const allocations = splitQtyForGroup(groupAvailable, groupSize)
      const allocated = allocations[myIdx] ?? 0
      pushing = msku.maxQty != null ? Math.min(allocated, msku.maxQty) : allocated
    }

    const splitPct = groupSize > 0 ? Math.round(100 / groupSize) : 100

    return {
      mskuId: msku.id, onHand, readyForSale: availableInInventory,
      avgUnitCost: avgUnitCostMap.get(key) ?? fbUnitCostMap.get(key) ?? null,
      avgCostCode: avgCostCodeMap.get(key) ?? fbCostCodeMap.get(key) ?? null,
      reserved, pendingOrders, pendingPayment, inbound, inboundPendingDeduct, inboundAmazonPendingDeduct,
      available, maxQty: msku.maxQty, pushing, lowStockBuffer,
      groupSize, splitPct, isDefaultSku: msku.isDefaultSku,
    }
  })

  return NextResponse.json({ data: results })
}
