/**
 * Default package preset resolution — shared by
 * POST /api/orders/apply-default-package-presets (manual "Apply Defaults") and
 * the Auto Process cycle, so both resolve presets identically:
 *   seller SKU → marketplace-SKU mapping → Product.defaultPackagePreset,
 *   falling back to a direct Product.sku match. Single-qty orders only.
 */
import { prisma } from '@/lib/prisma'

export type DefaultPresetProduct = { id: string; defaultPackagePreset: { id: string; name: string } | null }
export type SkuToProductMap = Map<string, DefaultPresetProduct>

/** Build a map: sellerSku → Product (with defaultPackagePreset). */
export async function loadSkuToDefaultPresetProduct(skus: string[]): Promise<SkuToProductMap> {
  const allSkus = Array.from(new Set(skus))

  // Two lookups: marketplace SKU mappings first, then direct product SKU match as fallback
  const [skuMappings, directProducts] = await Promise.all([
    prisma.productGradeMarketplaceSku.findMany({
      where: { sellerSku: { in: allSkus } },
      include: {
        product: {
          include: { defaultPackagePreset: { select: { id: true, name: true } } },
        },
      },
    }),
    prisma.product.findMany({
      where: { sku: { in: allSkus } },
      include: { defaultPackagePreset: { select: { id: true, name: true } } },
    }),
  ])

  const skuToProduct: SkuToProductMap = new Map()
  for (const m of skuMappings) {
    skuToProduct.set(m.sellerSku, m.product)
  }
  // Fallback: direct product SKU match (e.g. when item SKU was changed to internal SKU)
  for (const p of directProducts) {
    if (!skuToProduct.has(p.sku)) {
      skuToProduct.set(p.sku, p)
    }
  }
  return skuToProduct
}

export type DefaultPresetResolution =
  | { ok: true; preset: { id: string; name: string } }
  | { ok: false; reason: 'multi_qty' | 'no_sku' | 'sku_unmapped' | 'no_default_preset'; error: string }

/** Resolve the default package preset for one order (same rules/messages as the manual route). */
export function resolveDefaultPackagePreset(
  order: { items: { sellerSku: string | null; quantityOrdered: number }[] },
  skuToProduct: SkuToProductMap,
): DefaultPresetResolution {
  // Check single-qty constraint
  const totalQty = order.items.reduce((s, i) => s + i.quantityOrdered, 0)
  if (totalQty !== 1) {
    return { ok: false, reason: 'multi_qty', error: `Skipped: ${totalQty} qty (only single-qty orders supported)` }
  }

  // Find the seller SKU from the single item
  const sellerSku = order.items[0]?.sellerSku
  if (!sellerSku) {
    return { ok: false, reason: 'no_sku', error: 'Skipped: no seller SKU on order item' }
  }

  const product = skuToProduct.get(sellerSku)
  if (!product) {
    return { ok: false, reason: 'sku_unmapped', error: `Skipped: SKU "${sellerSku}" not mapped to a product` }
  }

  if (!product.defaultPackagePreset) {
    return { ok: false, reason: 'no_default_preset', error: 'Skipped: product has no default package preset' }
  }

  return { ok: true, preset: product.defaultPackagePreset }
}
