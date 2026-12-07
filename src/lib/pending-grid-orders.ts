import { prisma } from '@/lib/prisma'

/**
 * Pending fulfillment-grid demand, used to net the "Almost Here" presell inbound
 * qty (see getAlmostHereInbound / netPresellInbound in src/lib/inbound-onorder.ts).
 *
 * "Pending" here is exactly what the Unshipped Orders grid shows on its
 * "Pending Orders" tab (src/components/UnshippedOrders.tsx):
 *
 *   Marketplace orders (GET /api/orders?tab=pending, /api/orders/counts):
 *     Order.workflowStatus = 'PENDING'
 *     AND Order.orderStatus <> 'Pending'          (Amazon pending-payment hidden from grid)
 *     AND (fulfillmentChannel <> 'AFN' OR NULL)   (FBA excluded, accessorial kept)
 *     — any orderSource (amazon, backmarket, accessorial ACC-…), any account.
 *
 *   Wholesale orders (GET /api/wholesale/orders/for-grid?fulfillmentStatus=PENDING):
 *     SalesOrder.fulfillmentStatus = 'PENDING'
 *     AND SalesOrder.status NOT IN ('PENDING_APPROVAL','VOID')
 *
 * None of these hold inventory reservations yet (process moves them to
 * PROCESSING), so they are NOT reflected in getReconciledFgOnHand.
 * Every unit here is subtracted in full from presell inbound, floored at 0,
 * including paid Amazon MFN (which is also deducted from on-hand).
 */

const pgKey = (p: string, g: string | null | undefined) => `${p}:${g ?? ''}`

/** Grid-visible pending marketplace order filter (mirrors /api/orders tab=pending). */
const GRID_PENDING_ORDER_WHERE = {
  workflowStatus: 'PENDING' as const,
  orderStatus: { not: 'Pending' },
  OR: [{ fulfillmentChannel: { not: 'AFN' } }, { fulfillmentChannel: null }],
}

/**
 * Pending Amazon MFN order qty per sellerSku — the set the push deducts from
 * on-hand and, again, from presell inbound (same qty). Includes pending-payment
 * orders (orderStatus 'Pending'), which are hidden from the grid. FBA/AFN is
 * excluded. Paid (grid-visible) Amazon MFN units are also inside
 * getGridPendingUnits, so they are counted in both presell terms.
 */
export async function getAmazonMfnPendingBySku(
  amazonSkus: string[],
): Promise<Map<string, number>> {
  const total = new Map<string, number>()
  if (amazonSkus.length === 0) return total

  const items = await prisma.orderItem.findMany({
    where: {
      sellerSku: { in: amazonSkus },
      order: { fulfillmentChannel: 'MFN', orderSource: 'amazon', workflowStatus: 'PENDING' },
    },
    select: { sellerSku: true, quantityOrdered: true, quantityShipped: true },
  })
  for (const it of items) {
    if (!it.sellerSku) continue
    const qty = it.quantityOrdered - it.quantityShipped
    total.set(it.sellerSku, (total.get(it.sellerSku) ?? 0) + qty)
  }
  return total
}

/**
 * Every unit on the grid's Pending Orders tab, per `${productId}:${gradeId ?? ''}`
 * (fg-onhand key format). This is `allGridPendingUnits`: subtracted in full from
 * presell inbound (see netPresellInbound), with no on-hand offset.
 *
 * Includes paid Amazon MFN, Back Market, accessorial / channel-less, and
 * wholesale PENDING sales orders. Paid Amazon MFN stays in this total even
 * though the caller also passes that Amazon pending into netPresellInbound.
 * Amazon pending-payment (orderStatus 'Pending') and FBA (AFN) are excluded.
 *
 * Marketplace items resolve to product+grade the same way the Process Order
 * modal reserves stock (GET /api/orders/[orderId]/inventory):
 *   grade   = OrderItem.gradeId ?? mapped MSKU gradeId
 *   product = Product whose sku == sellerSku, else the mapped MSKU's product.
 * Items that resolve to no product are ignored.
 */
export async function getGridPendingUnits(
  productIds: string[],
): Promise<Map<string, number>> {
  const result = new Map<string, number>()
  if (productIds.length === 0) return result
  const add = (productId: string, gradeId: string | null, qty: number) => {
    if (qty <= 0) return
    const k = pgKey(productId, gradeId)
    result.set(k, (result.get(k) ?? 0) + qty)
  }

  // ── Marketplace orders ────────────────────────────────────────────────────
  // Narrow to sellerSkus that could resolve to one of these products.
  const [prodRows, mskuRows] = await Promise.all([
    prisma.product.findMany({ where: { id: { in: productIds } }, select: { sku: true } }),
    prisma.productGradeMarketplaceSku.findMany({ where: { productId: { in: productIds } }, select: { sellerSku: true } }),
  ])
  const candidateSkus = Array.from(new Set([...prodRows.map(p => p.sku), ...mskuRows.map(m => m.sellerSku)]))

  if (candidateSkus.length > 0) {
    const items = await prisma.orderItem.findMany({
      where: { sellerSku: { in: candidateSkus }, order: GRID_PENDING_ORDER_WHERE },
      select: {
        sellerSku: true, gradeId: true, quantityOrdered: true, quantityShipped: true,
        order: { select: { orderSource: true } },
      },
    })
    // Every grid-Pending line counts, including paid Amazon MFN. Pending-payment
    // and FBA are already excluded by GRID_PENDING_ORDER_WHERE.
    const relevant = items.filter(it => it.sellerSku)

    if (relevant.length > 0) {
      const skus = Array.from(new Set(relevant.map(it => it.sellerSku as string)))
      const [products, mskus] = await Promise.all([
        prisma.product.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true } }),
        prisma.productGradeMarketplaceSku.findMany({
          where: { sellerSku: { in: skus } },
          select: { sellerSku: true, marketplace: true, productId: true, gradeId: true },
          orderBy: { createdAt: 'asc' },
        }),
      ])
      const productBySku = new Map(products.map(p => [p.sku, p.id]))

      const wanted = new Set(productIds)
      for (const it of relevant) {
        const sku = it.sellerSku as string
        // Prefer the MSKU for this order's marketplace; fall back to any mapping.
        const msku = mskus.find(m => m.sellerSku === sku && m.marketplace === it.order.orderSource)
          ?? mskus.find(m => m.sellerSku === sku)
        const productId = productBySku.get(sku) ?? msku?.productId
        if (!productId || !wanted.has(productId)) continue
        const gradeId = it.gradeId ?? msku?.gradeId ?? null
        add(productId, gradeId, it.quantityOrdered - it.quantityShipped)
      }
    }
  }

  // ── Wholesale sales orders on the Pending tab ─────────────────────────────
  // Their soft reservations are only created on process (→ PROCESSING), which is
  // what the push's wholesale deduction counts — so PENDING lines aren't counted.
  const soItems = await prisma.salesOrderItem.findMany({
    where: {
      productId: { in: productIds },
      order: { fulfillmentStatus: 'PENDING', status: { notIn: ['PENDING_APPROVAL', 'VOID'] } },
    },
    select: { productId: true, gradeId: true, quantity: true },
  })
  for (const it of soItems) {
    if (!it.productId) continue
    add(it.productId, it.gradeId, Math.ceil(Number(it.quantity)))
  }

  return result
}
