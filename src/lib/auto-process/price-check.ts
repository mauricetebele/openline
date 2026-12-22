/**
 * Auto Process "possible price mistake" check.
 *
 * An otherwise-eligible order is skipped (left for manual processing) when the
 * sold item's FINISHED GOODS AVG UNIT COST is strictly higher than the per-unit
 * sale price.
 *
 * Finished goods avg unit cost: the same number shown in the Marketplace SKUs
 * "Avg Unit Cost" column (GET /api/marketplace-skus/qty-breakdown):
 *   AVG(COALESCE(pol."unitCost", s."unitCost", 0)) over IN_STOCK inventory
 *   serials in finished-goods locations, per product+grade.
 * Base unit cost only — no cost-code or repair amounts. The qty-breakdown
 * route's non-serialized "latest PO line" fallback is deliberately NOT used:
 * only real in-stock finished-goods units count, so no data → no skip.
 *
 * SKU → product+grade: the order item's seller SKU via the Amazon marketplace
 * SKU mapping (product_grade_marketplace_skus). If the SKU maps to more than one
 * product/grade it's ambiguous → not checked. Fallback: a direct Product.sku
 * match, only when the order item already carries a grade (otherwise the grade
 * — and so the cost — is unknown → not checked).
 *
 * Pure decision helpers are separate from the DB loader so they can be tested.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** Dollars → integer cents, robust to float noise (1.005 → 101, 19.999999999 → 2000). */
export function toCents(n: number): number {
  return Math.round(Number((n * 100).toFixed(4)))
}

const fmtCents = (c: number) => `$${(c / 100).toFixed(2)}`

const pgKey = (productId: string, gradeId: string | null | undefined) => `${productId}:${gradeId ?? ''}`

/**
 * Per-unit sale price. OrderItem.itemPrice is the LINE TOTAL for all units of
 * the line, so unit price = itemPrice / quantityOrdered. null = unknown.
 */
export function perUnitSalePrice(
  itemPrice: Prisma.Decimal | number | string | null | undefined,
  quantityOrdered: number,
): number | null {
  if (itemPrice == null) return null
  const total = Number(itemPrice)
  if (!Number.isFinite(total) || !(quantityOrdered > 0)) return null
  return total / quantityOrdered
}

export type PriceCheckDecision =
  | { kind: 'skip'; reason: string; costCents: number; priceCents: number }
  | { kind: 'pass'; costCents: number; priceCents: number }
  | { kind: 'unchecked'; why: string }

/** Skip reason shown on the order (autoProcessSkipReason) and in run history. */
export function priceMistakeReason(costCents: number, priceCents: number): string {
  return `Possible price mistake: finished goods avg unit cost (${fmtCents(costCents)}) is higher than sale price (${fmtCents(priceCents)})`
}

/**
 * Compare the finished-goods avg unit cost with the per-unit sale price.
 * Skip only when cost is STRICTLY higher (compared in whole cents). Missing or
 * non-finite inputs never skip.
 */
export function evaluatePriceCheck(avgUnitCost: number | null | undefined, salePrice: number | null | undefined): PriceCheckDecision {
  if (avgUnitCost == null || !Number.isFinite(avgUnitCost)) {
    return { kind: 'unchecked', why: 'no in-stock finished goods cost data' }
  }
  if (salePrice == null || !Number.isFinite(salePrice)) {
    return { kind: 'unchecked', why: 'no sale price on the order item' }
  }
  const costCents = toCents(avgUnitCost)
  const priceCents = toCents(salePrice)
  if (costCents > priceCents) {
    return { kind: 'skip', reason: priceMistakeReason(costCents, priceCents), costCents, priceCents }
  }
  return { kind: 'pass', costCents, priceCents }
}

export type SkuResolution =
  | { ok: true; productId: string; gradeId: string | null; source: 'marketplace_sku' | 'product_sku' }
  | { ok: false; why: string }

export interface PriceCheckContext {
  /** sellerSku → distinct Amazon mappings (product+grade). */
  amazonMappings: Map<string, { productId: string; gradeId: string | null }[]>
  /** Product.sku → productId (direct-match fallback). */
  directProducts: Map<string, string>
  /** `${productId}:${gradeId ?? ''}` → finished-goods avg unit cost of in-stock units. */
  fgAvgUnitCost: Map<string, number>
}

/** Map an order item's seller SKU to a product+grade (see file header for rules). */
export function resolveSkuProductGrade(
  item: { sellerSku: string | null; gradeId?: string | null },
  ctx: Pick<PriceCheckContext, 'amazonMappings' | 'directProducts'>,
): SkuResolution {
  const sku = item.sellerSku?.trim()
  if (!sku) return { ok: false, why: 'no seller SKU on the order item' }

  const mapped = ctx.amazonMappings.get(sku) ?? []
  const distinct = new Map(mapped.map(m => [pgKey(m.productId, m.gradeId), m]))
  if (distinct.size === 1) {
    const m = Array.from(distinct.values())[0]
    return { ok: true, productId: m.productId, gradeId: m.gradeId, source: 'marketplace_sku' }
  }
  if (distinct.size > 1) {
    return { ok: false, why: `SKU "${sku}" maps to ${distinct.size} different product/grade combinations` }
  }

  const productId = ctx.directProducts.get(sku)
  if (productId) {
    if (!item.gradeId) return { ok: false, why: `SKU "${sku}" matches a product directly but the grade is unknown` }
    return { ok: true, productId, gradeId: item.gradeId, source: 'product_sku' }
  }
  return { ok: false, why: `SKU "${sku}" is not mapped to a product` }
}

type PriceCheckItem = {
  sellerSku: string | null
  gradeId?: string | null
  quantityOrdered: number
  itemPrice: Prisma.Decimal | number | string | null
}

/** The single sold line of a single-unit order (lines with qty 0 are ignored). */
function soldItem<T extends PriceCheckItem>(items: T[]): T | null {
  const sold = items.filter(i => i.quantityOrdered > 0)
  return sold.length === 1 ? sold[0] : null
}

export type OrderPriceCheck = PriceCheckDecision & { sellerSku: string | null }

/** Full per-order check: resolve SKU → product+grade → FG avg cost, compare with sale price. */
export function priceCheckOrder(order: { items: PriceCheckItem[] }, ctx: PriceCheckContext): OrderPriceCheck {
  const item = soldItem(order.items)
  if (!item) return { kind: 'unchecked', why: 'not a single sold line', sellerSku: null }
  const res = resolveSkuProductGrade(item, ctx)
  if (!res.ok) return { kind: 'unchecked', why: res.why, sellerSku: item.sellerSku }
  const cost = ctx.fgAvgUnitCost.get(pgKey(res.productId, res.gradeId))
  const decision = evaluatePriceCheck(cost ?? null, perUnitSalePrice(item.itemPrice, item.quantityOrdered))
  if (decision.kind === 'unchecked' && cost == null) {
    return { kind: 'unchecked', why: `no in-stock finished goods units with cost for SKU "${item.sellerSku}"`, sellerSku: item.sellerSku }
  }
  return { ...decision, sellerSku: item.sellerSku }
}

/** Decision-trail line for a non-skip result (skips are logged by the cycle's skip()). */
export function priceCheckNote(stage: string, r: OrderPriceCheck): string {
  if (r.kind === 'pass') {
    return `${stage}: price check OK — finished goods avg unit cost ${fmtCents(r.costCents)} ≤ sale price ${fmtCents(r.priceCents)}`
  }
  if (r.kind === 'unchecked') return `${stage}: price check not applied — ${r.why}`
  return `${stage}: price check — ${r.reason}`
}

// ── DB loader ────────────────────────────────────────────────────────────────

/**
 * Load everything needed to price-check the given orders in three batched
 * queries. Throws on DB errors — the caller must catch and NOT skip.
 */
export async function loadPriceCheckContext(orders: { items: PriceCheckItem[] }[]): Promise<PriceCheckContext> {
  const ctx: PriceCheckContext = { amazonMappings: new Map(), directProducts: new Map(), fgAvgUnitCost: new Map() }
  const skus = Array.from(new Set(
    orders.flatMap(o => o.items.map(i => i.sellerSku?.trim()).filter((s): s is string => !!s)),
  ))
  if (skus.length === 0) return ctx

  const [mappings, products] = await Promise.all([
    prisma.productGradeMarketplaceSku.findMany({
      where:   { sellerSku: { in: skus }, marketplace: 'amazon' },
      select:  { sellerSku: true, productId: true, gradeId: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.product.findMany({ where: { sku: { in: skus } }, select: { id: true, sku: true } }),
  ])
  for (const m of mappings) {
    const list = ctx.amazonMappings.get(m.sellerSku) ?? []
    list.push({ productId: m.productId, gradeId: m.gradeId })
    ctx.amazonMappings.set(m.sellerSku, list)
  }
  for (const p of products) ctx.directProducts.set(p.sku, p.id)

  const productIds = new Set<string>()
  for (const o of orders) {
    const item = soldItem(o.items)
    if (!item) continue
    const r = resolveSkuProductGrade(item, ctx)
    if (r.ok) productIds.add(r.productId)
  }
  if (productIds.size === 0) return ctx

  // Same formula as the Marketplace SKUs "Avg Unit Cost" (qty-breakdown route).
  const rows = await prisma.$queryRaw<{ productId: string; gradeId: string | null; avgUnitCost: number | null }[]>`
    SELECT s."productId", s."gradeId",
      AVG(COALESCE(pol."unitCost", s."unitCost", 0))::float8 AS "avgUnitCost"
    FROM inventory_serials s
    JOIN locations loc ON loc.id = s."locationId" AND loc."isFinishedGoods" = true
    LEFT JOIN po_receipt_lines prl ON prl.id = s."receiptLineId"
    LEFT JOIN purchase_order_lines pol ON pol.id = prl."purchaseOrderLineId"
    WHERE s.status = 'IN_STOCK'
      AND s."productId" IN (${Prisma.join(Array.from(productIds))})
    GROUP BY s."productId", s."gradeId"
  `
  for (const r of rows) {
    if (r.avgUnitCost != null) ctx.fgAvgUnitCost.set(pgKey(r.productId, r.gradeId), Number(r.avgUnitCost))
  }
  return ctx
}
