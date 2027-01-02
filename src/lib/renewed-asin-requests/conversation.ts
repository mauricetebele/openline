/**
 * Case-conversation helpers for Renewed ASIN Requests.
 * Events live on renewed_asin_request_events; structured fields are stored in
 * the existing `detail` text column (JSON) so production needs no schema change.
 */

export const RENEWED_ASIN_CONVERSATION_ACTIONS = [
  'amazon_message',
  'seller_reply_requested',
  'seller_reply_sent',
] as const
export type RenewedAsinConversationAction = (typeof RENEWED_ASIN_CONVERSATION_ACTIONS)[number]

export const AMAZON_MESSAGE_MAX_LENGTH = 20000
export const SELLER_REPLY_MAX_LENGTH = 5000

export interface ConversationEventLike {
  id?: string
  action: string
  detail: string | null
  createdAt: string | Date
  actorLabel?: string
}

export interface AmazonMessageDetail {
  body: string
  receivedAt: string | null
}

export interface SellerReplySentDetail {
  eventId: string
  sentAt: string | null
}

export function isRenewedAsinConversationAction(value: string): value is RenewedAsinConversationAction {
  return (RENEWED_ASIN_CONVERSATION_ACTIONS as readonly string[]).includes(value)
}

export function encodeAmazonMessageDetail(body: string, receivedAt: string): string {
  return JSON.stringify({ body, receivedAt })
}

export function parseAmazonMessageDetail(detail: string | null | undefined): AmazonMessageDetail {
  if (!detail) return { body: '', receivedAt: null }
  try {
    const parsed = JSON.parse(detail) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const row = parsed as Record<string, unknown>
      if (typeof row.body === 'string') {
        return {
          body: row.body,
          receivedAt: typeof row.receivedAt === 'string' ? row.receivedAt : null,
        }
      }
    }
  } catch {
    // Older or hand-written events may store the Amazon body as plain text.
  }
  return { body: detail, receivedAt: null }
}

export function encodeSellerReplySentDetail(eventId: string, sentAt: string): string {
  return JSON.stringify({ eventId, sentAt })
}

export function parseSellerReplySentDetail(detail: string | null | undefined): SellerReplySentDetail | null {
  if (!detail) return null
  try {
    const parsed = JSON.parse(detail) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const row = parsed as Record<string, unknown>
      if (typeof row.eventId === 'string' && row.eventId) {
        return {
          eventId: row.eventId,
          sentAt: typeof row.sentAt === 'string' ? row.sentAt : null,
        }
      }
    }
  } catch {
    return null
  }
  return null
}

export function parseIsoTimestamp(raw: string | null | undefined): string | null {
  if (raw == null) return null
  const value = raw.trim()
  if (!value) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString()
}

export function conversationEvents<T extends ConversationEventLike>(events: T[] | undefined | null): T[] {
  if (!events?.length) return []
  return events
    .filter(ev => isRenewedAsinConversationAction(ev.action))
    .slice()
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
}

export function latestConversationEvent<T extends ConversationEventLike>(events: T[] | undefined | null): T | null {
  const rows = conversationEvents(events)
  return rows.length ? rows[rows.length - 1] : null
}

/** True when the latest conversation event is an Amazon reply we have not answered. */
export function hasUnansweredAmazonReply(events: ConversationEventLike[] | undefined | null): boolean {
  return latestConversationEvent(events)?.action === 'amazon_message'
}

export function sellerReplyBody(detail: string | null | undefined): string {
  return detail ?? ''
}

export function conversationEventTimestamp(event: ConversationEventLike): string {
  if (event.action === 'amazon_message') {
    return parseAmazonMessageDetail(event.detail).receivedAt || new Date(event.createdAt).toISOString()
  }
  if (event.action === 'seller_reply_sent') {
    return parseSellerReplySentDetail(event.detail)?.sentAt || new Date(event.createdAt).toISOString()
  }
  return new Date(event.createdAt).toISOString()
}

export function conversationEventBody(event: ConversationEventLike): string {
  if (event.action === 'amazon_message') return parseAmazonMessageDetail(event.detail).body
  if (event.action === 'seller_reply_requested') return sellerReplyBody(event.detail)
  if (event.action === 'seller_reply_sent') {
    const sent = parseSellerReplySentDetail(event.detail)
    return sent ? `Sent to Amazon` : (event.detail ?? 'Sent to Amazon')
  }
  return event.detail ?? ''
}

export function sentEventIds(events: ConversationEventLike[] | undefined | null): Set<string> {
  const ids = new Set<string>()
  for (const ev of events ?? []) {
    if (ev.action !== 'seller_reply_sent') continue
    const sent = parseSellerReplySentDetail(ev.detail)
    if (sent?.eventId) ids.add(sent.eventId)
  }
  return ids
}
