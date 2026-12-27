/**
 * Decide whether a CS Beta / MAXIMUS thread still has an unanswered buyer
 * message that needs a proposed response and reviewer action.
 *
 * Holdover auto-replies and extra follow-up messages do not close the current
 * buyer turn. An approved reply, a SENT / NO_RESPONSE_NEEDED status, or a
 * successful send after the latest inbound does.
 */
import { currentReplyAlreadySent } from './send-gate'

export type CsBetaNeedsReplyMessage = {
  direction?: string | null
  kind?: string | null
  receivedAt?: Date | string | null
}

export type CsBetaNeedsReplySendAttempt = {
  status?: string | null
  sentAt?: Date | string | null
}

export type CsBetaNeedsReplyInput = {
  status: string
  messages?: CsBetaNeedsReplyMessage[] | null
  sendAttempts?: CsBetaNeedsReplySendAttempt[] | null
}

const CLOSED_STATUSES = new Set(['SENT', 'NO_RESPONSE_NEEDED'])
const OPEN_REVIEW_STATUSES = new Set(['NEEDS_REVIEW', 'APPROVED', 'REJECTED', 'SEND_FAILED'])

function toMs(value: Date | string | null | undefined): number {
  if (!value) return 0
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(ms) ? 0 : ms
}

function isInbound(message: CsBetaNeedsReplyMessage): boolean {
  return !message.direction || message.direction === 'INBOUND'
}

function latestInboundAt(messages: CsBetaNeedsReplyMessage[]): Date | null {
  let latest: Date | null = null
  let latestMs = -1
  for (const message of messages) {
    if (!isInbound(message)) continue
    const ms = toMs(message.receivedAt)
    if (ms >= latestMs) {
      latestMs = ms
      latest = message.receivedAt instanceof Date
        ? message.receivedAt
        : new Date(ms)
    }
  }
  return latest
}

function lastSuccessfulSendAt(sendAttempts: CsBetaNeedsReplySendAttempt[]): Date | string | null {
  let latest: Date | string | null = null
  let latestMs = -1
  for (const attempt of sendAttempts) {
    if (attempt.status !== 'SENT') continue
    const ms = toMs(attempt.sentAt)
    if (ms >= latestMs) {
      latestMs = ms
      latest = attempt.sentAt ?? null
    }
  }
  return latest
}

/** True when a real seller reply (not holdover / follow-up) landed after the latest buyer message. */
export function csBetaHasAnsweringOutboundAfterLatestInbound(
  messages: CsBetaNeedsReplyMessage[] | null | undefined,
): boolean {
  if (!messages?.length) return false
  const inboundAt = latestInboundAt(messages)
  if (!inboundAt) return false
  const inboundMs = inboundAt.getTime()
  return messages.some(message => {
    if (message.direction !== 'OUTBOUND') return false
    if (message.kind === 'HOLDOVER' || message.kind === 'FOLLOW_UP') return false
    return toMs(message.receivedAt) >= inboundMs
  })
}

/**
 * True when MAXIMUS should show a proposed response and the review composer.
 * Existing SENT / NO_RESPONSE_NEEDED rows keep their stored draft text; callers
 * hide it instead of requiring a data migration.
 */
export function csBetaShouldShowProposedResponse(thread: CsBetaNeedsReplyInput): boolean {
  if (CLOSED_STATUSES.has(thread.status)) return false
  if (!OPEN_REVIEW_STATUSES.has(thread.status)) return false

  const messages = thread.messages ?? []
  const inboundAt = latestInboundAt(messages)
  if (messages.length > 0 && !inboundAt) return false

  if (currentReplyAlreadySent({
    latestInboundAt: inboundAt,
    lastSentAt: lastSuccessfulSendAt(thread.sendAttempts ?? []),
  })) {
    return false
  }

  if (csBetaHasAnsweringOutboundAfterLatestInbound(messages)) return false

  return true
}

export function csBetaThreadNeedsReply(thread: CsBetaNeedsReplyInput): boolean {
  return csBetaShouldShowProposedResponse(thread)
}
