/** Amazon order ids look like 111-1234567-1234567. */
export const AMAZON_ORDER_ID_RE = /\b(\d{3}-\d{7}-\d{7})\b/

export function parseAmazonOrderId(explicit?: string | null, ...texts: Array<string | null | undefined>): string | null {
  const fromExplicit = explicit?.trim()
  if (fromExplicit && AMAZON_ORDER_ID_RE.test(fromExplicit)) {
    return fromExplicit.match(AMAZON_ORDER_ID_RE)![1]
  }
  for (const text of texts) {
    if (!text) continue
    const m = text.match(AMAZON_ORDER_ID_RE)
    if (m) return m[1]
  }
  return null
}

export function normalizeBuyerAlias(value: string): string {
  const trimmed = value.trim()
  const angle = trimmed.match(/<([^>]+)>/)
  return (angle?.[1] ?? trimmed).trim().toLowerCase()
}

export function buyerDisplayName(sender: string, buyerAlias: string): string | null {
  const trimmed = sender.trim()
  const named = trimmed.match(/^"?([^"<]+)"?\s*</)
  if (named?.[1]?.trim()) return named[1].trim()
  if (trimmed && trimmed.toLowerCase() !== buyerAlias.toLowerCase() && !trimmed.includes('@')) return trimmed
  return null
}

/**
 * Thread grouping: same Amazon order + same buyer alias.
 * Pre-sale / no order number: Gmail thread id, else buyer alias.
 */
export function csBetaThreadKey(opts: {
  amazonOrderId: string | null
  buyerAlias: string
  gmailThreadId?: string | null
}): string {
  const buyer = normalizeBuyerAlias(opts.buyerAlias)
  if (opts.amazonOrderId) return `order:${opts.amazonOrderId}|buyer:${buyer}`
  if (opts.gmailThreadId?.trim()) return `gmail:${opts.gmailThreadId.trim()}|buyer:${buyer}`
  return `presale:buyer:${buyer}`
}

export function isMarketplaceAlias(address: string): boolean {
  return /@marketplace\.amazon\./i.test(address)
}
