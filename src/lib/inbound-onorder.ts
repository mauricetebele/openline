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
 * Presell inbound net of grid-Pending demand and Amazon MFN pending, for one
 * product+grade.
 *
 * The push is layered as
 *   available = max(0, onHand − amazonPending − wholesale)  ← on-hand portion (unchanged)
 *             + netPresellInbound(…)                         ← presell portion
 *
 * presellNet = max(0, inbound − gridPending − amazonPending)
 *
 * `amazonPending` is the same Amazon MFN pending qty the on-hand term subtracts
 * (same SKU/product scope, including pending-payment, excluding FBA/AFN). It is
 * subtracted here again on purpose: Amazon pending comes off on-hand and off
 * presell. Grid-Pending units (paid Amazon MFN, Back Market, accessorial,
 * wholesale PENDING) still come off presell in full via `gridPending`, so paid
 * Amazon MFN that is already inside `gridPending` is counted in both presell
 * terms. Pushes with no presell inbound are unchanged, because this function
 * returns 0 and the on-hand portion is left alone.
 *
 * Examples (wholesale reserved = 0):
 *   5 on hand, 3 non-Amazon grid pending, amazonPending 0, 10 inbound → 5 + 7 = 12
 *   5 on hand, 3 Amazon MFN pending also in gridPending, 10 inbound → 2 + 4 = 6
 */
export function netPresellInbound(p: {
  inbound: number
  /** All grid-Pending units for this product+grade (see getGridPendingUnits). */
  gridPending: number
  /** Amazon MFN pending already subtracted from on-hand, same scope. */
  amazonPending: number
}): number {
  if (p.inbound <= 0) return 0
  return Math.max(0, p.inbound - p.gridPending - p.amazonPending)
}
