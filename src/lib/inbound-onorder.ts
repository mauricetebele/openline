import { prisma } from '@/lib/prisma'

/**
 * Presell ("Almost Here") inbound units per `${productId}:${gradeId ?? ''}`.
 *
 * For every OPEN purchase order flagged `almostHere`, each line contributes
 *   floor(po.inboundPushPct / 100 × outstanding)
 * where outstanding = max(0, line.qty − Σ receiptLines.qtyReceived).
 *
 * The per-PO percentage is applied HERE, so callers add the returned value
 * straight into availability (it is already weighted). Keyed to match
 * `getReconciledFgOnHand` (src/lib/fg-onhand.ts) so inbound lines up with
 * on-hand by product+grade. A fully-received PO flips to status RECEIVED (no
 * outstanding), and CANCELLED POs are excluded — so neither contributes.
 */
const pgKey = (p: string, g: string | null | undefined) => `${p}:${g ?? ''}`

export async function getAlmostHereInbound(productIds?: string[]): Promise<Map<string, number>> {
  const prodFilter = productIds && productIds.length ? { productId: { in: productIds } } : {}

  const lines = await prisma.purchaseOrderLine.findMany({
    where: {
      ...prodFilter,
      purchaseOrder: { almostHere: true, status: 'OPEN' },
    },
    select: {
      productId: true,
      gradeId: true,
      qty: true,
      purchaseOrder: { select: { inboundPushPct: true } },
      receiptLines: { select: { qtyReceived: true } },
    },
  })

  const result = new Map<string, number>()
  for (const l of lines) {
    const received = l.receiptLines.reduce((s, r) => s + r.qtyReceived, 0)
    const outstanding = Math.max(0, l.qty - received)
    if (outstanding === 0) continue
    const pct = Math.min(100, Math.max(0, l.purchaseOrder.inboundPushPct))
    const presell = Math.floor((pct / 100) * outstanding)
    if (presell === 0) continue
    const key = pgKey(l.productId, l.gradeId)
    result.set(key, (result.get(key) ?? 0) + presell)
  }

  return result
}

/**
 * Presell inbound net of Pending fulfillment-grid demand, for one product+grade.
 *
 * The push is layered as
 *   available = max(0, onHand − amazonPending − wholesale)  ← on-hand portion (unchanged)
 *             + netPresellInbound(…)                         ← presell portion
 *
 * Pending grid orders are deducted from the presell portion only, floored at 0,
 * without double counting:
 *   - Paid Amazon MFN pending (`amazonGridPending`) is ALREADY subtracted from
 *     on-hand above. Only the part on-hand couldn't cover (hidden by the
 *     max(0, …) floor) is taken from inbound. Wholesale reservations are physical
 *     stock, so they claim on-hand first.
 *   - Other grid-Pending units (`undeductedPending`: Back Market, accessorial,
 *     wholesale PENDING, …) are not deducted anywhere else, so they come straight
 *     off inbound. They're NOT subtracted from the on-hand portion so pushes with
 *     no presell inbound behave exactly as before.
 * Amazon pending-payment orders are not on the grid, so their overflow is not
 * taken from inbound (they still reduce on-hand as before).
 */
export function netPresellInbound(p: {
  inbound: number
  onHand: number
  wholesale: number
  amazonGridPending: number
  undeductedPending: number
}): number {
  if (p.inbound <= 0) return 0
  const onHandForOrders = Math.max(0, p.onHand - p.wholesale)
  const amazonOverflow = Math.max(0, p.amazonGridPending - onHandForOrders)
  return Math.max(0, p.inbound - amazonOverflow - p.undeductedPending)
}
