/**
 * Extract the buyer's actual written text from Amazon Buyer-Seller Messaging
 * emails. Incoming CS Beta `bodyText` is stored raw; this parser is display-only.
 *
 * Amazon wraps the buyer note in boilerplate such as "You have received a
 * message from an Amazon customer", order/ASIN tables, "Begin message" /
 * "End message", "Was this email helpful?", "Report suspicious activity",
 * privacy/legal footers, and quoted prior replies. When extraction is
 * uncertain, callers should show the original text unchanged.
 */

export type BuyerMessageConfidence = 'high' | 'medium' | 'none'

export interface BuyerMessageExtraction {
  /** Buyer's written text, or the full original when extraction is unsafe. */
  buyerText: string
  /** True when surrounding Amazon wrapper / quoted history was removed. */
  stripped: boolean
  confidence: BuyerMessageConfidence
  originalText: string
}

const BEGIN_MESSAGE_RE = /(?:^|\n)[ \t]*(?:[-_=*]{2,}[ \t]*)?begin message(?:[ \t]*[-_=*]{2,})?[ \t]*(?:\n|$)/i
const END_MESSAGE_RE = /(?:^|\n)[ \t]*(?:[-_=*]{2,}[ \t]*)?end message(?:[ \t]*[-_=*]{2,})?[ \t]*(?:\n|$)/i

const AMAZON_WRAPPER_HINTS: RegExp[] = [
  /you have received a message from (?:an )?amazon customer/i,
  /you have received a message from the amazon seller/i,
  /buyer[- ]seller messaging/i,
  /was this email helpful\??/i,
  /report suspicious activity/i,
  /this email was sent from a notification-only address/i,
  /(?:^|\n)[ \t]*(?:[-_=*]{2,}[ \t]*)?begin message\b/i,
  /(?:^|\n)order id\s*[:#]/i,
  /amazon\.com uses filtering technology/i,
  /we retain all messages buyers and sellers send/i,
]

const FOOTER_START_RE = /(?:^|\n)[ \t]*(?:was this email helpful\??|report suspicious activity|this email was sent from a notification-only address|for your information:|we hope you found this (?:e-?mail|message)|amazon\.com uses filtering technology|we retain all messages buyers and sellers send|to help protect the trust and safety|view this message in (?:your )?seller central|resolve case|no response needed)/i

const QUOTE_START_RE = /(?:^|\n)(?:[ \t]*on .{8,120} wrote:[ \t]*|[ \t]*-{2,}[ \t]*original message[ \t]*-{2,}[ \t]*|[ \t]*from:[ \t].+\n[ \t]*(?:sent|date):[ \t].+|[ \t]*_{5,}[ \t]*|[ \t]*>{1,}.+)/i

const HEADER_LINE_RE = /^(?:you have received a message\b.*|order(?: id)?\s*[:#].*|asin\s*[:#].*|product(?: name)?\s*[:#].*|sku\s*[:#].*|quantity\s*[:#].*|item(?:s)?\s*[:#].*|#\s+asin\b.*|\d+\s+b0[a-z0-9]{8}\b.*|buyer(?:'s)? name\s*[:#].*|message from amazon customer.*|dear seller,?|hello(?: from amazon)?,?)$/i

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function trimBlock(text: string): string {
  return text.replace(/^\s+/, '').replace(/\s+$/, '')
}

function looksLikeAmazonWrapper(text: string): boolean {
  return AMAZON_WRAPPER_HINTS.some(re => re.test(text))
}

function sliceBetweenMarkers(text: string): string | null {
  const begin = BEGIN_MESSAGE_RE.exec(text)
  if (!begin || begin.index == null) return null
  const afterBegin = begin.index + begin[0].length
  const rest = text.slice(afterBegin)
  const end = END_MESSAGE_RE.exec(rest)
  const inner = end && end.index != null ? rest.slice(0, end.index) : rest
  const cleaned = stripQuotedHistory(stripFooter(inner))
  return trimBlock(cleaned) || null
}

function stripFooter(text: string): string {
  const match = FOOTER_START_RE.exec(text)
  if (!match || match.index == null) return text
  return text.slice(0, match.index)
}

function stripQuotedHistory(text: string): string {
  const match = QUOTE_START_RE.exec(text)
  if (!match || match.index == null || match.index === 0) return text
  const kept = trimBlock(text.slice(0, match.index))
  return kept || text
}

function stripAmazonHeader(text: string): string {
  const lines = text.split('\n')
  let i = 0
  let sawWrapper = false
  while (i < lines.length) {
    const line = lines[i].trim()
    if (!line) {
      i += 1
      continue
    }
    if (HEADER_LINE_RE.test(line) || /^[-_=*]{5,}$/.test(line) || /^[*]{5,}$/.test(line)) {
      sawWrapper = true
      i += 1
      continue
    }
    if (/^#\s*asin\b/i.test(line) || /^\d+\s+[A-Z0-9]{10}\b/.test(line)) {
      sawWrapper = true
      i += 1
      continue
    }
    break
  }
  if (!sawWrapper) return text
  return lines.slice(i).join('\n')
}

function extractByStripping(text: string): string | null {
  if (!looksLikeAmazonWrapper(text)) return null
  let next = stripAmazonHeader(text)
  next = stripFooter(next)
  next = stripQuotedHistory(next)
  next = trimBlock(next)
  if (!next) return null
  if (next === trimBlock(text)) return null
  // If stripping left almost the entire original, treat as uncertain.
  if (next.length >= trimBlock(text).length * 0.95) return null
  return next
}

function fallback(originalText: string): BuyerMessageExtraction {
  return {
    buyerText: originalText,
    stripped: false,
    confidence: 'none',
    originalText,
  }
}

/**
 * Identify the buyer's written message inside an Amazon notification email.
 * Never mutates or drops the original: uncertain parses return `originalText`.
 */
export function extractBuyerWrittenMessage(raw: string | null | undefined): BuyerMessageExtraction {
  const originalText = raw ?? ''
  if (!originalText.trim()) return fallback(originalText)

  const text = normalizeNewlines(originalText)
  const marked = sliceBetweenMarkers(text)
  if (marked) {
    const stripped = marked !== trimBlock(text)
    return {
      buyerText: marked,
      stripped,
      confidence: 'high',
      originalText,
    }
  }

  const strippedBody = extractByStripping(text)
  if (strippedBody) {
    return {
      buyerText: strippedBody,
      stripped: true,
      confidence: 'medium',
      originalText,
    }
  }

  return fallback(originalText)
}
