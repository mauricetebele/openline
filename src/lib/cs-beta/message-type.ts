/**
 * Classify a MAXIMUS inbox thread from subject, summary, latest buyer text,
 * and whether an Amazon order id is present. No stored category is required.
 */
import { extractBuyerWrittenMessage } from './buyer-message'

export const CS_BETA_MESSAGE_TYPES = [
  'PRE_ORDER_INQUIRY',
  'DELIVERY_ISSUE',
  'RETURN_INQUIRY',
  'REFUND_INQUIRY',
  'CANCELLATION',
  'PRODUCT_ISSUE',
  'THANK_YOU_CLOSED',
  'GENERAL_INQUIRY',
] as const

export type CsBetaMessageType = typeof CS_BETA_MESSAGE_TYPES[number]

export const CS_BETA_MESSAGE_TYPE_LABEL: Record<CsBetaMessageType, string> = {
  PRE_ORDER_INQUIRY: 'Pre-Order Inquiry',
  DELIVERY_ISSUE: 'Delivery Issue',
  RETURN_INQUIRY: 'Return Inquiry',
  REFUND_INQUIRY: 'Refund Inquiry',
  CANCELLATION: 'Cancellation',
  PRODUCT_ISSUE: 'Product Issue',
  THANK_YOU_CLOSED: 'Thank You / Closed',
  GENERAL_INQUIRY: 'General Inquiry',
}

export type CsBetaMessageTypeInput = {
  amazonOrderId?: string | null
  subject?: string | null
  summary?: string | null
  latestBuyerMessage?: string | null
}

const CANCELLATION_RE = /\b(cancel(?:lation|led|ing)?|cancelar|cancelaci[oó]n)\b/i
const RETURN_RE = /\b(returns?|returning|returned|return label|rma|exchange|restock(?:ing)?(?: fee)?|send(?:ing)? (?:it|this) back|devoluci[oó]n|devolver)\b/i
const REFUND_RE = /\b(refunds?|refunded|money back|reimburs(?:e|ement)|partial refund|reembolso)\b/i
const DELIVERY_RE = /\b(deliver(?:y|ed)|missing package|never (?:arrived|received)|not received|didn'?t (?:arrive|receive)|late delivery|tracking|wrong address|lost package|shipment|shipping status|where is my (?:order|package)|hasn'?t arrived|entrega|seguimiento|no (?:ha )?llegado)\b/i
const PRODUCT_RE = /\b(defect(?:ive)?|damaged?|broken|cracked|scratch(?:ed)?|locked|icloud|wrong item|missing accessor(?:y|ies)|not working|doesn'?t work|won'?t (?:turn on|charge|boot)|troubleshoot|battery|dead pixel|faulty|da[nñ]ado|defectuoso)\b/i
const THANK_YOU_RE = /\b(thank(?:s| you)|thx|appreciate(?:d)?|all set|never ?mind|no longer need|please close|that(?:'s| is) all|gracias)\b/i
const PRE_ORDER_RE = /\b(before (?:i|we) (?:buy|order|purchase)|thinking (?:of|about) (?:buying|ordering)|compatible|compatibility|unlocked|warranty|pre-?sale|does this (?:phone|work)|will this work)\b/i

function buyerText(raw: string | null | undefined): string {
  if (!raw?.trim()) return ''
  return extractBuyerWrittenMessage(raw).buyerText
}

function haystack(parts: Array<string | null | undefined>): string {
  return parts.filter((part): part is string => !!part?.trim()).join('\n')
}

function classifyText(text: string, hasOrder: boolean): CsBetaMessageType | null {
  if (!text.trim()) return null
  if (CANCELLATION_RE.test(text)) return 'CANCELLATION'
  if (RETURN_RE.test(text)) return 'RETURN_INQUIRY'
  if (REFUND_RE.test(text)) return 'REFUND_INQUIRY'
  if (DELIVERY_RE.test(text)) return 'DELIVERY_ISSUE'
  if (PRODUCT_RE.test(text)) return 'PRODUCT_ISSUE'
  if (THANK_YOU_RE.test(text) && !/\?/.test(text)) return 'THANK_YOU_CLOSED'
  if (!hasOrder && PRE_ORDER_RE.test(text)) return 'PRE_ORDER_INQUIRY'
  return null
}

export function classifyCsBetaMessageType(input: CsBetaMessageTypeInput): CsBetaMessageType {
  const hasOrder = !!input.amazonOrderId?.trim()
  const latest = buyerText(input.latestBuyerMessage)
  const fromLatest = classifyText(latest, hasOrder)
  if (fromLatest) return fromLatest

  const fromMeta = classifyText(haystack([input.subject, input.summary]), hasOrder)
  if (fromMeta) return fromMeta

  if (!hasOrder) return 'PRE_ORDER_INQUIRY'
  return 'GENERAL_INQUIRY'
}

export function csBetaMessageTypeLabel(type: string | null | undefined): string {
  if (type && type in CS_BETA_MESSAGE_TYPE_LABEL) {
    return CS_BETA_MESSAGE_TYPE_LABEL[type as CsBetaMessageType]
  }
  return CS_BETA_MESSAGE_TYPE_LABEL.GENERAL_INQUIRY
}
