/**
 * Build several Amazon catalog search queries from an internal product's
 * attributes. Broader queries run after the most specific so a miss on
 * color/carrier still finds the Renewed listing.
 */
import type { CatalogQuery, InternalProductAttrs } from './types'

function clean(s: string | null | undefined): string {
  return (s ?? '').replace(/[\[\]]/g, ' ').replace(/\s+/g, ' ').trim()
}

function joinKeywords(parts: Array<string | null | undefined>): string {
  return parts.map(clean).filter(Boolean).join(' ')
}

function pushKeyword(out: CatalogQuery[], seen: Set<string>, parts: Array<string | null | undefined>) {
  const keywords = joinKeywords(parts)
  if (keywords.length < 4) return
  const key = `k:${keywords.toLowerCase()}`
  if (seen.has(key)) return
  seen.add(key)
  out.push({ kind: 'keywords', keywords })
}

export function catalogQueryLabel(q: CatalogQuery): string {
  return q.kind === 'keywords' ? q.keywords : `${q.identifiersType}:${q.identifiers}`
}

export function buildCatalogQueries(attrs: InternalProductAttrs): CatalogQuery[] {
  const out: CatalogQuery[] = []
  const seen = new Set<string>()

  if (attrs.upc) {
    const type = attrs.upc.length === 12 ? 'UPC' : attrs.upc.length === 13 ? 'EAN' : 'GTIN'
    const key = `i:${type}:${attrs.upc}`
    seen.add(key)
    out.push({ kind: 'identifiers', identifiers: attrs.upc, identifiersType: type })
  }

  const { brand, model, storage, color, carrier, description } = attrs

  pushKeyword(out, seen, [brand, model, storage, color, carrier, 'Renewed'])
  pushKeyword(out, seen, [brand, model, storage, color, 'Renewed'])
  pushKeyword(out, seen, [brand, model, storage, carrier, 'Renewed'])
  pushKeyword(out, seen, [brand, model, storage, 'Renewed'])
  pushKeyword(out, seen, [brand, model, 'Renewed'])
  pushKeyword(out, seen, [brand, model, storage, color, 'Renewed Premium'])

  const desc = clean(description)
  if (desc) pushKeyword(out, seen, [desc, 'Renewed'])

  // Last-resort: SKU tokens without hyphens, plus Renewed.
  if (out.filter(q => q.kind === 'keywords').length === 0 && attrs.sku) {
    pushKeyword(out, seen, [attrs.sku.replace(/-/g, ' '), 'Renewed'])
  }

  return out.slice(0, 8)
}
