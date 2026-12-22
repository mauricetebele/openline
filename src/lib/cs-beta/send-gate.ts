/**
 * Gates for sending an admin-approved CS Beta reply.
 * Real approved threads send automatically. Sample, rejected, and already-sent
 * threads never send.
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
