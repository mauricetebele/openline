/**
 * Gates for sending an admin-approved CS Beta reply.
 * Real approved threads send automatically. Sample, rejected, and already-sent
 * replies never send. Idempotency is scoped to the current buyer turn: a SENT
 * attempt after the latest inbound message means this reply already went out.
 */
export function csBetaMailbox(): string {
  return (process.env.CS_BETA_MAILBOX || 'maximus@openline.us').trim().toLowerCase()
}

export type SendGateInput = {
  status: string
  isSample: boolean
  approvedResponse: string | null | undefined
  replyToAddress: string | null | undefined
  alreadySent?: boolean
}

/**
 * True when this thread already has a successful send for the current turn.
 * A SENT attempt from an earlier turn (before the latest inbound buyer message)
 * does not count, so multi-turn threads and stuck APPROVED recoveries can send.
 */
export function currentReplyAlreadySent(opts: {
  latestInboundAt?: Date | string | null
  lastSentAt?: Date | string | null
}): boolean {
  if (!opts.lastSentAt) return false
  if (!opts.latestInboundAt) return true
  const sentAt = new Date(opts.lastSentAt).getTime()
  const inboundAt = new Date(opts.latestInboundAt).getTime()
  if (Number.isNaN(sentAt) || Number.isNaN(inboundAt)) return false
  return sentAt >= inboundAt
}

export function evaluateSendGate(thread: SendGateInput): { ok: true } | { ok: false; reason: string } {
  if (thread.isSample) {
    return { ok: false, reason: 'Sample threads are never sent to a buyer.' }
  }
  if (thread.alreadySent || thread.status === 'SENT') {
    return { ok: false, reason: 'This approved reply was already sent. It will not be sent again.' }
  }
  if (thread.status !== 'APPROVED' && thread.status !== 'SEND_FAILED') {
    return { ok: false, reason: `Thread status is ${thread.status}; only an approved response can be sent.` }
  }
  if (!thread.approvedResponse?.trim()) {
    return { ok: false, reason: 'No approved response is stored on this thread.' }
  }
  if (!thread.replyToAddress?.trim()) {
    return { ok: false, reason: 'No buyer reply-to address is stored on this thread.' }
  }
  return { ok: true }
}
