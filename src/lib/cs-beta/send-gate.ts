/**
 * Sending a buyer reply is allowed only when every gate is open.
 * Default is closed: CS_BETA_SEND_ENABLED must be the string "true".
 */
export function isCsBetaSendEnabled(): boolean {
  return process.env.CS_BETA_SEND_ENABLED === 'true'
}

export function csBetaMailbox(): string {
  return (process.env.CS_BETA_MAILBOX || 'maximus@openline.us').trim().toLowerCase()
}

export type SendGateInput = {
  status: string
  isSample: boolean
  approvedResponse: string | null | undefined
  replyToAddress: string | null | undefined
}

export function evaluateSendGate(thread: SendGateInput): { ok: true } | { ok: false; reason: string } {
  if (!isCsBetaSendEnabled()) {
    return { ok: false, reason: 'Sending is disabled (CS_BETA_SEND_ENABLED is not true). No email was sent.' }
  }
  if (thread.isSample) {
    return { ok: false, reason: 'Sample threads are never sent to a buyer.' }
  }
  if (thread.status !== 'APPROVED') {
    return { ok: false, reason: `Thread status is ${thread.status}; only APPROVED responses can be sent.` }
  }
  if (!thread.approvedResponse?.trim()) {
    return { ok: false, reason: 'No approved response is stored on this thread.' }
  }
  if (!thread.replyToAddress?.trim()) {
    return { ok: false, reason: 'No buyer reply-to address is stored on this thread.' }
  }
  return { ok: true }
}
