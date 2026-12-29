/**
 * Parse SP-API Catalog Items 2022-04-01 searchCatalogItems responses and
 * rank Renewed / Renewed Premium titles ahead of other catalog hits.
 */
import { parseProductAttrs } from '@/lib/product-attributes'
import { RENEWED_ASIN_MARKETPLACE_ID, type CatalogCandidate } from './types'

export interface CatalogSearchResponse {
  numberOfResults?: number
  items?: CatalogItem[]
  pagination?: { nextToken?: string }
}

interface CatalogItem {
  asin?: string
  summaries?: Array<{
    marketplaceId?: string
    itemName?: string
    brand?: string
    manufacturer?: string
    color?: string
    size?: string
    modelNumber?: string
  }>
  attributes?: Record<string, unknown>
  identifiers?: Array<{
    marketplaceId?: string
    identifiers?: Array<{ identifierType?: string; identifier?: string }>
  }>
  images?: Array<{
    marketplaceId?: string
    images?: Array<{ variant?: string; link?: string; height?: number; width?: number }>
  }>
}

export function isRenewedTitle(title: string): boolean {
  return /\brenewed\b/i.test(title)
}

export function isRenewedPremiumTitle(title: string): boolean {
  return /renewed\s+premium/i.test(title)
}

function marketplacePick<T extends { marketplaceId?: string }>(rows: T[] | undefined, marketplaceId: string): T | undefined {
  if (!rows?.length) return undefined
  return rows.find(r => r.marketplaceId === marketplaceId) ?? rows[0]
}

function attrString(attributes: Record<string, unknown> | undefined, keys: string[]): string | null {
  if (!attributes) return null
  for (const key of keys) {
    const raw = attributes[key]
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
    if (Array.isArray(raw) && raw.length) {
      const first = raw[0] as { value?: unknown } | string
      if (typeof first === 'string' && first.trim()) return first.trim()
      if (first && typeof first === 'object' && typeof first.value === 'string' && first.value.trim()) {
        return first.value.trim()
      }
    }
  }
  return null
}

function detectCarrierFromTitle(title: string): string | null {
  if (/\bunlocked\b/i.test(title)) return 'Unlocked'
  if (/\bAT\s*&\s*T\b/i.test(title)) return 'AT&T'
  if (/\bVerizon\b/i.test(title)) return 'Verizon'
  if (/\bT[-\s]?Mobile\b/i.test(title)) return 'T-Mobile'
  if (/\bSprint\b/i.test(title)) return 'Sprint'
  if (/\bWi-?Fi\b/i.test(title)) return 'Wi-Fi'
  return null
}

export function parseCatalogItem(
  item: CatalogItem,
  marketplaceId = RENEWED_ASIN_MARKETPLACE_ID,
): CatalogCandidate | null {
  const asin = (item.asin ?? '').trim().toUpperCase()
  if (!/^[A-Z0-9]{10}$/.test(asin)) return null

  const summary = marketplacePick(item.summaries, marketplaceId)
  const title = (summary?.itemName ?? '').trim()
  if (!title) return null

  const parsed = parseProductAttrs(title)
  const imageSet = marketplacePick(item.images, marketplaceId)?.images ?? []
  const main = imageSet.find(i => i.variant === 'MAIN') ?? imageSet[0]
  const idSet = marketplacePick(item.identifiers, marketplaceId)?.identifiers ?? []

  return {
    asin,
    title,
    brand: summary?.brand ?? summary?.manufacturer ?? attrString(item.attributes, ['brand', 'manufacturer']),
    color: summary?.color ?? parsed.color ?? attrString(item.attributes, ['color', 'color_name']),
    storage: parsed.storage ?? attrString(item.attributes, ['memory_storage_capacity', 'hard_disk', 'storage_capacity']),
    carrier: detectCarrierFromTitle(title) ?? attrString(item.attributes, ['wireless_provider', 'carrier']),
    imageUrl: main?.link ?? null,
    identifiers: idSet
      .filter(i => i.identifier && i.identifierType)
      .map(i => ({ type: String(i.identifierType), value: String(i.identifier) })),
    renewed: isRenewedTitle(title),
    renewedPremium: isRenewedPremiumTitle(title),
  }
}

export function parseCatalogSearchResponse(
  payload: unknown,
  marketplaceId = RENEWED_ASIN_MARKETPLACE_ID,
): CatalogCandidate[] {
  const body = payload as CatalogSearchResponse | null
  const items = Array.isArray(body?.items) ? body!.items! : []
  const out: CatalogCandidate[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const parsed = parseCatalogItem(item, marketplaceId)
    if (!parsed || seen.has(parsed.asin)) continue
    seen.add(parsed.asin)
    out.push(parsed)
  }
  return out
}

/** Deduplicate by ASIN, keeping the first (richest) occurrence. */
export function mergeCandidates(groups: CatalogCandidate[][]): CatalogCandidate[] {
  const map = new Map<string, CatalogCandidate>()
  for (const group of groups) {
    for (const c of group) {
      if (!map.has(c.asin)) map.set(c.asin, c)
    }
  }
  return Array.from(map.values())
}

/**
 * Prefer titles that contain "Renewed". Renewed Premium stays in the list and
 * is flagged on the candidate. If nothing is Renewed, keep the original hits
 * so the matcher can still report a low-confidence / no-match outcome.
 */
export function preferRenewedCandidates(candidates: CatalogCandidate[]): CatalogCandidate[] {
  const renewed = candidates.filter(c => c.renewed)
  const pool = renewed.length ? renewed : candidates
  return [...pool].sort((a, b) => {
    if (a.renewedPremium !== b.renewedPremium) return a.renewedPremium ? -1 : 1
    if (a.renewed !== b.renewed) return a.renewed ? -1 : 1
    return a.title.localeCompare(b.title)
  })
}
