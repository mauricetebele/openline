/** Shared types for Renewed ASIN Requests and the blank UPC bank. */

export const RENEWED_ASIN_REQUEST_STATUSES = [
  'draft',
  'ready',
  'sending_to_amazon',
  'submitted_to_amazon',
  'awaiting_seller_reply',
  'asin_created',
  'rejected',
] as const
export type RenewedAsinRequestStatus = (typeof RENEWED_ASIN_REQUEST_STATUSES)[number]

export const BLANK_UPC_STATUSES = ['available', 'assigned', 'used', 'void'] as const
export type BlankUpcStatus = (typeof BLANK_UPC_STATUSES)[number]

export const RENEWED_ASIN_ATTRIBUTE_SUGGESTIONS = [
  'Storage',
  'Color',
  'Carrier',
  'Model year',
  'Chip',
  'RAM',
  'Screen size',
  'Connectivity',
] as const

export interface RenewedAsinDifference {
  attribute: string
  referenceValue: string
  newValue: string
}

export interface RenewedAsinActor {
  type: 'user' | 'nori' | 'system'
  id?: string | null
  label: string
}

export function isRenewedAsinRequestStatus(value: string): value is RenewedAsinRequestStatus {
  return (RENEWED_ASIN_REQUEST_STATUSES as readonly string[]).includes(value)
}

export function isBlankUpcStatus(value: string): value is BlankUpcStatus {
  return (BLANK_UPC_STATUSES as readonly string[]).includes(value)
}

export const INTERNAL_SKU_MAX_LENGTH = 100

export function parseInternalSku(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const value = raw.trim()
  return value ? value : null
}

export function parseAsin(raw: string): string | null {
  const v = raw.trim()
  const m = v.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})/i) || v.match(/\b([A-Z0-9]{10})\b/i)
  const asin = (m?.[1] ?? v).toUpperCase()
  return /^[A-Z0-9]{10}$/.test(asin) ? asin : null
}

export function amazonDpUrl(asin: string): string {
  return `https://www.amazon.com/dp/${asin}`
}

export function amazonCaseUrl(caseId: string): string {
  return `https://sellercentral.amazon.com/cu/case-dashboard/view-case?caseID=${encodeURIComponent(caseId)}`
}

export function parseDifferences(raw: unknown): RenewedAsinDifference[] {
  if (!Array.isArray(raw)) return []
  const out: RenewedAsinDifference[] = []
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const attribute = typeof r.attribute === 'string' ? r.attribute.trim() : ''
    const referenceValue = typeof r.referenceValue === 'string' ? r.referenceValue.trim() : ''
    const newValue = typeof r.newValue === 'string' ? r.newValue.trim() : ''
    if (!attribute && !referenceValue && !newValue) continue
    out.push({ attribute, referenceValue, newValue })
  }
  return out
}
