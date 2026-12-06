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
 */

const pgKey = (p: string, g: string | null | undefined) => `${p}:${g ?? ''}`

/** Grid-visible pending marketplace order filter (mirrors /api/orders tab=pending). */
const GRID_PENDING_ORDER_WHERE = {
  workflowStatus: 'PENDING' as const,
  orderStatus: { not: 'Pending' },
  OR: [{ fulfillmentChannel: { not: 'AFN' } }, { fulfillmentChannel: null }],
}

/**
 * Pending Amazon MFN order qty per sellerSku — the set the push already deducts
 * from on-hand. `total` includes pending-payment orders (existing push behaviour);
 * `grid` is only the paid ones that appear on the grid's Pending tab.
 */
export async function getAmazonMfnPendingBySku(
  amazonSkus: string[],
): Promise<{ total: Map<string, number>; grid: Map<string, number> }> {
  const total = new Map<string, number>()
  const grid = new Map<string, number>()
  if (amazonSkus.length === 0) return { total, grid }

  const items = await prisma.orderItem.findMany({
    where: {
      sellerSku: { in: amazonSkus },
      order: { fulfillmentChannel: 'MFN', orderSource: 'amazon', workflowStatus: 'PENDING' },
    },
    select: { sellerSku: true, quantityOrdered: true, quantityShipped: true, order: { select: { orderStatus: true } } },
  })
  for (const it of items) {
    if (!it.sellerSku) continue
    const qty = it.quantityOrdered - it.quantityShipped
    total.set(it.sellerSku, (total.get(it.sellerSku) ?? 0) + qty)
    if (it.order.orderStatus !== 'Pending') grid.set(it.sellerSku, (grid.get(it.sellerSku) ?? 0) + qty)
  }
  return { total, grid }
}

/**
 * Units on grid-Pending orders that the push does NOT already deduct anywhere,
 * per `${productId}:${gradeId ?? ''}` (fg-onhand key format).
 *
 * `alreadyDeductedAmazonSkus` = the Amazon sellerSkus whose MFN pending qty the
 * caller subtracts from on-hand (getAmazonMfnPendingBySku). Amazon MFN items on
 * those SKUs are skipped here so they are never counted twice. Everything else
 * on the Pending tab is included: Back Market, accessorial / channel-less,
 * Amazon items on SKUs not in that set, and wholesale PENDING sales orders.
 *
 * Marketplace items resolve to product+grade the same way the Process Order
 * modal reserves stock (GET /api/orders/[orderId]/inventory):
 *   grade   = OrderItem.gradeId ?? mapped MSKU gradeId
 *   product = Product whose sku == sellerSku, else the mapped MSKU's product.
 * Items that resolve to no product are ignored.
 */
export async function getUndeductedGridPending(
  productIds: string[],
  alreadyDeductedAmazonSkus: Set<string>,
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
        order: { select: { orderSource: true, fulfillmentChannel: true } },
      },
    })
    const relevant = items.filter(it => it.sellerSku && !(
      it.order.orderSource === 'amazon' && it.order.fulfillmentChannel === 'MFN' &&
      alreadyDeductedAmazonSkus.has(it.sellerSku)
    ))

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
