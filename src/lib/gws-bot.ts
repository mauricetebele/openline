/**
 * GWS Bot — shared logic for the GoWholesale auto-cart / reserve rules.
 *
 * Used by the app-authenticated control panel routes (/api/gws-bot/*), the
 * Nori Bearer routes (/api/nori/gws-bot*), the GwsBotPanel UI, and unit tests.
 * Pure module: no Prisma / Next imports so it is safe on client + server.
 *
 * Product match order (first hit wins):
 *   1. exact_sku — GoWholesale ID (e.g. GWS194346195169R), case-insensitive.
 *   2. base_id   — numeric product ID / UPC inside GWS<digits><suffix>, so a
 *                  rule saved for ...R also covers ...N and the bare ID.
 *   3. title     — case-insensitive containment (either direction).
 */
import { z } from 'zod'

export const GWS_CONDITION_PRESETS = [
  'Certified Refurbished',
  'Refurbished',
  'New',
  'Open Box',
  'Used - Like New',
  'Used - Good',
] as const

export const GWS_RUN_LOG_STATUSES = [
  'added_to_cart',
  'reserved',
  'skipped_price_cap',
  'skipped_condition',
  'skipped_disabled',
  'sold_out',
  'error',
] as const
export type GwsRunLogStatus = (typeof GWS_RUN_LOG_STATUSES)[number]

// ─── ID extraction ────────────────────────────────────────────────────────────

/** GWS + digits + optional letter suffix (condition code). */
const GWS_SKU_RE = /^GWS(\d+)([A-Z]*)$/i

/** Last non-empty path segment of a URL-ish string (query / hash / trailing slash stripped). */
function lastPathSegment(input: string): string {
  const noQuery = input.split(/[?#]/, 1)[0]
  const parts = noQuery.split('/').filter(Boolean)
  return parts.length ? parts[parts.length - 1] : ''
}

/**
 * Returns the uppercased GoWholesale product ID (e.g. "GWS194346195169R") from
 * either a GoWholesale product URL or a raw SKU, or null when none is present.
 */
export function extractGwsSku(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (!trimmed) return null
  let candidate = lastPathSegment(trimmed)
  try {
    candidate = decodeURIComponent(candidate)
  } catch { /* keep raw */ }
  candidate = candidate.trim()
  return GWS_SKU_RE.test(candidate) ? candidate.toUpperCase() : null
}

/**
 * Returns the base numeric product ID / UPC (e.g. "194346195169") from a GWS
 * SKU or a GoWholesale URL containing one, or null for non-GWS input.
 */
export function extractGwsBaseId(input: string | null | undefined): string | null {
  const sku = extractGwsSku(input)
  if (!sku) return null
  const m = GWS_SKU_RE.exec(sku)
  return m ? m[1] : null
}

/** Derives { sku, baseId } for persistence: an explicit SKU wins over the URL. */
export function deriveGwsIds(input: { sku?: string | null; url?: string | null }): {
  sku: string | null
  baseId: string | null
} {
  const manual = typeof input.sku === 'string' ? input.sku.trim() : ''
  const sku = extractGwsSku(manual) ?? extractGwsSku(input.url) ?? (manual ? manual.toUpperCase() : null)
  const baseId = extractGwsBaseId(sku) ?? extractGwsBaseId(input.url)
  return { sku, baseId }
}

// ─── Rule evaluation ──────────────────────────────────────────────────────────

export interface GwsConditionCap {
  condition: string
  maxPrice: number
}

export interface GwsBotProductRule {
  id: string
  title: string
  sku?: string | null
  baseId?: string | null
  url?: string | null
  maxQty?: number | null
  enabled: boolean
  notes?: string | null
  conditionCaps: GwsConditionCap[]
}

export interface GwsBotRuleConfig {
  enabled: boolean
  products: GwsBotProductRule[]
}

export interface GwsRestockItem {
  title?: string | null
  sku?: string | null
  url?: string | null
  condition?: string | null
  unitPrice: number
}

export type GwsMatchTier = 'exact_sku' | 'base_id' | 'title'

export type GwsRuleDecision = {
  decision: 'allow' | 'skip'
  status: GwsRunLogStatus | 'unmatched'
  reason: string
  matchedProduct: GwsBotProductRule | null
  matchTier: GwsMatchTier | null
  matchedCondition: string | null
  maxPrice: number | null
  maxQty: number | null
}

const norm = (s: string | null | undefined) => (typeof s === 'string' ? s.trim().toLowerCase() : '')

function productSku(p: GwsBotProductRule): string | null {
  return extractGwsSku(p.sku) ?? extractGwsSku(p.url)
}
function productBaseId(p: GwsBotProductRule): string | null {
  const explicit = typeof p.baseId === 'string' && /^\d+$/.test(p.baseId.trim()) ? p.baseId.trim() : null
  return explicit ?? extractGwsBaseId(p.sku) ?? extractGwsBaseId(p.url)
}

/** Finds the watched product for an incoming item using the 3-tier order. */
export function matchGwsProduct(
  products: GwsBotProductRule[],
  item: Pick<GwsRestockItem, 'title' | 'sku' | 'url'>,
): { product: GwsBotProductRule; tier: GwsMatchTier } | null {
  const itemSku = extractGwsSku(item.sku) ?? extractGwsSku(item.url)
  const itemBase = extractGwsBaseId(itemSku)

  if (itemSku) {
    const hit = products.find(p => productSku(p) === itemSku)
    if (hit) return { product: hit, tier: 'exact_sku' }
  }
  if (itemBase) {
    const hit = products.find(p => productBaseId(p) === itemBase)
    if (hit) return { product: hit, tier: 'base_id' }
  }
  const itemTitle = norm(item.title)
  if (itemTitle) {
    const hit = products.find(p => {
      const t = norm(p.title)
      return !!t && (itemTitle.includes(t) || t.includes(itemTitle))
    })
    if (hit) return { product: hit, tier: 'title' }
  }
  return null
}

/** Decides whether Nori may add the restocked item to cart / reserve it. */
export function evaluateGwsProductRule(config: GwsBotRuleConfig, item: GwsRestockItem): GwsRuleDecision {
  const base = { matchedProduct: null, matchTier: null, matchedCondition: null, maxPrice: null, maxQty: null }

  if (!config.enabled) {
    return { ...base, decision: 'skip', status: 'skipped_disabled', reason: 'GWS Bot is paused (global switch off)' }
  }

  const match = matchGwsProduct(config.products, item)
  if (!match) {
    return { ...base, decision: 'skip', status: 'unmatched', reason: 'No watched product matches this item' }
  }

  const { product, tier } = match
  const matched = { ...base, matchedProduct: product, matchTier: tier, maxQty: product.maxQty ?? null }

  if (!product.enabled) {
    return { ...matched, decision: 'skip', status: 'skipped_disabled', reason: `Watched product "${product.title}" is disabled` }
  }

  const cond = norm(item.condition)
  const cap = cond ? product.conditionCaps.find(c => norm(c.condition) === cond) : undefined
  if (!cap) {
    return {
      ...matched,
      decision: 'skip',
      status: 'skipped_condition',
      reason: `No price cap for condition "${item.condition ?? ''}" on "${product.title}"`,
    }
  }

  const withCap = { ...matched, matchedCondition: cap.condition, maxPrice: cap.maxPrice }
  if (!(item.unitPrice <= cap.maxPrice)) {
    return {
      ...withCap,
      decision: 'skip',
      status: 'skipped_price_cap',
      reason: `Unit price $${item.unitPrice} exceeds cap $${cap.maxPrice} for ${cap.condition}`,
    }
  }

  return {
    ...withCap,
    decision: 'allow',
    status: 'added_to_cart',
    reason: `Unit price $${item.unitPrice} is within cap $${cap.maxPrice} for ${cap.condition}`,
  }
}

/** Coerces a stored Json value into a clean GwsConditionCap[] (drops junk). */
export function parseConditionCaps(value: unknown): GwsConditionCap[] {
  const parsed = conditionCapsSchema.safeParse(value)
  if (parsed.success) return parsed.data
  if (!Array.isArray(value)) return []
  return value.flatMap(v => {
    const one = conditionCapSchema.safeParse(v)
    return one.success ? [one.data] : []
  })
}

// ─── Zod schemas ──────────────────────────────────────────────────────────────

const optText = (max: number) =>
  z.union([z.string().trim().max(max), z.null()]).optional().transform(v => (v ? v : v === undefined ? undefined : null))

export const conditionCapSchema = z.object({
  condition: z.string().trim().min(1, 'Condition is required').max(100),
  maxPrice: z.coerce.number().finite().nonnegative('Max price must be ≥ 0').max(1_000_000),
})

/** Caps list; condition names must be unique (case-insensitive). */
export const conditionCapsSchema = z
  .array(conditionCapSchema)
  .max(50)
  .superRefine((caps, ctx) => {
    const seen = new Set<string>()
    caps.forEach((c, i) => {
      const k = c.condition.toLowerCase()
      if (seen.has(k)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, 'condition'], message: `Duplicate condition "${c.condition}"` })
      }
      seen.add(k)
    })
  })

const maxQtySchema = z.union([z.coerce.number().int().positive().max(100_000), z.null()]).optional()

export const gwsProductCreateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(300),
  sku: optText(100),
  url: optText(2000),
  maxQty: maxQtySchema,
  enabled: z.boolean().optional().default(true),
  notes: optText(2000),
  conditionCaps: conditionCapsSchema.optional().default([]),
})
export type GwsProductCreateInput = z.infer<typeof gwsProductCreateSchema>

export const gwsProductUpdateSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required').max(300).optional(),
    sku: optText(100),
    url: optText(2000),
    maxQty: maxQtySchema,
    enabled: z.boolean().optional(),
    notes: optText(2000),
    conditionCaps: conditionCapsSchema.optional(),
  })
  .refine(v => Object.values(v).some(x => x !== undefined), { message: 'No fields to update' })
export type GwsProductUpdateInput = z.infer<typeof gwsProductUpdateSchema>

export const gwsConfigUpdateSchema = z.object({ enabled: z.boolean() })

export const gwsRunLogSchema = z.object({
  productId: z.string().trim().min(1).max(100).nullish(),
  productTitle: z.string().trim().min(1, 'productTitle is required').max(500),
  sku: z.string().trim().max(100).nullish(),
  url: z.string().trim().max(2000).nullish(),
  condition: z.string().trim().max(100).nullish(),
  unitPrice: z.coerce.number().finite().nonnegative().nullish(),
  qty: z.coerce.number().int().nonnegative().max(100_000).nullish(),
  status: z.enum(GWS_RUN_LOG_STATUSES),
  note: z.string().trim().max(5000).nullish(),
})
export type GwsRunLogInput = z.infer<typeof gwsRunLogSchema>

/** Formats Zod issues as a single readable error string for API responses. */
export function formatZodError(err: z.ZodError): string {
  return err.issues.map(i => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ')
}
