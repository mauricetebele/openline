/**
 * Fire-and-forget helper to push marketplace quantities for specific products.
 * Called after inventory-changing events (order processing, cancellation, FBA
 * reservations, etc.) to minimize the window where Amazon shows stale quantities.
 *
 * Groups MSKUs by (productId, gradeId) and applies the split logic so each SKU
 * in a shared-inventory group gets its correct share.
 *
 * Errors are logged but never thrown — this must never block the main operation.
 */
import { waitUntil } from '@vercel/functions'
import { prisma } from '@/lib/prisma'
import {
  getBmContext,
  calculateGroupQuantities,
} from '@/app/api/marketplace-skus/push-qty/route'
import type { BulkQuantities, SeeSawFlip } from '@/app/api/marketplace-skus/push-qty/route'
import { updateListingQuantity as updateAmazonQty } from '@/lib/amazon/listings'
import { getReconciledFgOnHand } from '@/lib/fg-onhand'
import { getAlmostHereInbound } from '@/lib/inbound-onorder'

function pgKey(productId: string, gradeId: string | null | undefined): string {
  return `${productId}::${gradeId ?? 'NULL'}`
}

export function pushQtyForProducts(productIds: string[]): void {
  if (productIds.length === 0) return

  const unique = Array.from(new Set(productIds))

  // Run in the background, catching all errors. Wrapped in waitUntil so Vercel
  // keeps the serverless instance alive until the push finishes — a bare
  // fire-and-forget IIFE can be frozen/killed once the HTTP response is sent,
  // silently dropping the qty push. Off-platform (local dev) waitUntil throws,
  // so we fall back to letting the promise run on its own.
  const work = (async () => {
    try {
      const mskus = await prisma.productGradeMarketplaceSku.findMany({
        // Suspended SKUs included even when syncQty is off so we push 0 for them.
        where: { productId: { in: unique }, OR: [{ syncQty: true }, { suspended: true }] },
        include: {
          product: { select: { id: true, sku: true } },
          grade: { select: { id: true, grade: true } },
          marketplaceListing: { select: { fulfillmentChannel: true } },
        },
      })

      if (mskus.length === 0) return

      // Filter out FBA SKUs — Amazon manages FBA inventory
      const filtered = mskus.filter(
        (m) => m.marketplaceListing?.fulfillmentChannel !== 'FBA',
      )
      if (filtered.length === 0) return

      // Group by (productId, gradeId) for split calculation. Suspended SKUs are
      // excluded so their units flow to siblings; they are force-pushed 0 below.
      const groups = new Map<string, typeof filtered>()
      for (const msku of filtered) {
        if (msku.suspended) continue
        const key = pgKey(msku.productId, msku.gradeId)
        const group = groups.get(key)
        if (group) group.push(msku)
        else groups.set(key, [msku])
      }

      // Bulk compute quantities
      const allProductIds = Array.from(new Set(filtered.map(m => m.productId)))
      const amazonSkus = Array.from(new Set(filtered.filter(m => m.marketplace === 'amazon').map(m => m.sellerSku)))

      // Serial-truth finished-goods on-hand (net of hard reserves) — avoids pushing
      // ghost units when the InventoryItem.qty counter has drifted high.
      const fgOnHand = await getReconciledFgOnHand(allProductIds)
      const inventoryMap = new Map<string, number>()
      for (const [k, v] of Array.from(fgOnHand.entries())) {
        const sep = k.indexOf(':')
        inventoryMap.set(pgKey(k.slice(0, sep), k.slice(sep + 1) || null), v)
      }

      const pendingMap = new Map<string, number>()
      if (amazonSkus.length > 0) {
        const pendingGroups = await prisma.orderItem.groupBy({
          by: ['sellerSku'],
          where: {
            sellerSku: { in: amazonSkus },
            order: { fulfillmentChannel: 'MFN', orderSource: 'amazon', workflowStatus: 'PENDING' },
          },
          _sum: { quantityOrdered: true, quantityShipped: true },
        })
        for (const g of pendingGroups) {
          if (g.sellerSku) pendingMap.set(g.sellerSku, (g._sum.quantityOrdered ?? 0) - (g._sum.quantityShipped ?? 0))
        }
      }

      const whGroups = await prisma.salesOrderInventoryReservation.groupBy({
        by: ['productId', 'gradeId'],
        where: {
          productId: { in: allProductIds },
          location: { isFinishedGoods: true },
          salesOrder: { fulfillmentStatus: { in: ['PROCESSING'] } },
        },
        _sum: { qtyReserved: true },
      })
      const wholesaleMap = new Map<string, number>()
      for (const g of whGroups) wholesaleMap.set(pgKey(g.productId, g.gradeId), g._sum.qtyReserved ?? 0)

      // Presell inbound per product+grade from "Almost Here" POs (already %-weighted).
      const inbound = await getAlmostHereInbound(allProductIds)
      const inboundMap = new Map<string, number>()
      for (const [k, v] of Array.from(inbound.entries())) {
        const sep = k.indexOf(':')
        inboundMap.set(pgKey(k.slice(0, sep), k.slice(sep + 1) || null), v)
      }

      const bulk: BulkQuantities = { inventoryMap, pendingMap, wholesaleMap, inboundMap }

      // Compute split quantities per group (+ see-saw rotation)
      const qtyMap = new Map<string, number>()
      const seeSawFlips: SeeSawFlip[] = []
      const nowMs = Date.now()
      groups.forEach(group => {
        const { qtys, flips } = calculateGroupQuantities(group, bulk, nowMs)
        qtys.forEach((qty, id) => qtyMap.set(id, qty))
        if (flips.length) seeSawFlips.push(...flips)
      })
      for (const f of seeSawFlips) {
        await prisma.productGradeMarketplaceSku.update({
          where: { id: f.id },
          data: { seeSawActive: f.seeSawActive, seeSawFlippedAt: f.seeSawFlippedAt },
        }).catch(() => {})
      }

      // Push each MSKU with its split quantity
      const { bmClient, bmListingsCache } = await getBmContext(filtered)

      for (const msku of filtered) {
        // Never push a sync-off, non-suspended SKU — its marketplace qty is managed
        // manually and must not be overwritten.
        if (!msku.syncQty && !msku.suspended) continue
        const finalQty = msku.suspended ? 0 : (qtyMap.get(msku.id) ?? 0)
        try {
          if (msku.marketplace === 'amazon') {
            const accountId = msku.accountId ?? (await prisma.amazonAccount.findFirst({ where: { isActive: true } }))?.id
            if (!accountId) throw new Error('No active Amazon account found')
            await updateAmazonQty(accountId, msku.sellerSku, finalQty)
          } else if (msku.marketplace === 'backmarket') {
            if (!bmClient || !bmListingsCache) throw new Error('No active Back Market credentials')
            const listingId = bmListingsCache.get(msku.sellerSku)
            if (!listingId) throw new Error(`BM listing not found for SKU ${msku.sellerSku}`)
            await bmClient.updateListingQuantity(listingId, finalQty)
          }
          await prisma.productGradeMarketplaceSku.update({
            where: { id: msku.id },
            data: { lastPushedQty: finalQty, lastPushedAt: new Date() },
          }).catch(() => {})
          console.log(`[pushQtyForProducts] Pushed ${msku.sellerSku} → ${finalQty}`)
        } catch (err) {
          console.error(
            `[pushQtyForProducts] Failed for ${msku.sellerSku}:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
    } catch (err) {
      console.error(
        '[pushQtyForProducts] Error:',
        err instanceof Error ? err.message : err,
      )
    }
  })()

  try {
    waitUntil(work)
  } catch {
    work.catch(() => {})
  }
}
