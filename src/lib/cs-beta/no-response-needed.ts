/**
 * Amazon Buyer-Seller Messaging emails include a Seller Central
 * "Resolve Case" / no-response-needed URL. MAXIMUS cannot call that
 * endpoint without a Seller Central browser session, so the UI opens
 * the exact link and records NO_RESPONSE_NEEDED locally.
 */

const AMAZON_NO_RESPONSE_NEEDED_HOST = 'sellercentral.amazon.com'
const AMAZON_NO_RESPONSE_NEEDED_PATH = '/messaging/no-response-needed'
const AMAZON_NO_RESPONSE_NEEDED_URL_RE =
  /https:\/\/sellercentral\.amazon\.com\/messaging\/no-response-needed(?:\?[^\s<>"']*)?/gi
const TRAILING_PUNCTUATION_RE = /[.,;:!?)"'\]]+$/

export type CsBetaInboundMessageLike = {
  bodyText?: string | null
  direction?: string | null
  receivedAt?: Date | string | null
}

function decodeAmazonEmailText(text: string): string {
  return text.replace(/&amp;/gi, '&')
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(TRAILING_PUNCTUATION_RE, '')
}

/** Validate a candidate URL; return the cleaned original string, or null. */
export function validateAmazonNoResponseNeededUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = stripTrailingPunctuation(decodeAmazonEmailText(raw.trim()))
  if (!cleaned) return null
  try {
    const parsed = new URL(cleaned)
    if (
      parsed.protocol === 'https:'
      && parsed.hostname === AMAZON_NO_RESPONSE_NEEDED_HOST
      && parsed.pathname === AMAZON_NO_RESPONSE_NEEDED_PATH
    ) {
      return cleaned
    }
  } catch {
    return null
  }
  return null
}

/**
 * Parse the Amazon no-response-needed URL from inbound message text.
 * Handles `&amp;` entities and trailing punctuation. Rejects any other host or path.
 */
export function extractAmazonNoResponseNeededUrl(text: string | null | undefined): string | null {
  if (!text) return null
  const decoded = decodeAmazonEmailText(text)
  const matches = decoded.match(AMAZON_NO_RESPONSE_NEEDED_URL_RE) ?? []
  for (const match of matches) {
    const valid = validateAmazonNoResponseNeededUrl(match)
    if (valid) return valid
  }
  return null
}

function receivedAtMs(value: Date | string | null | undefined): number {
  if (!value) return 0
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Given a thread's messages, return the latest inbound message's valid
 * Amazon no-response-needed URL, walking newest first.
 */
export function latestAmazonNoResponseNeededUrl(
  messages: CsBetaInboundMessageLike[] | null | undefined,
): string | null {
  if (!messages?.length) return null
  const inbound = messages
    .filter(m => !m.direction || m.direction === 'INBOUND')
    .slice()
    .sort((a, b) => receivedAtMs(b.receivedAt) - receivedAtMs(a.receivedAt))

  for (const message of inbound) {
    const url = extractAmazonNoResponseNeededUrl(message.bodyText)
    if (url) return url
  }
  return null
}
