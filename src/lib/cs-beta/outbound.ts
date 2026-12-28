/**
 * Shared CS Beta Gmail send: MIME + maximus mailbox + threading headers.
 */
import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from './mailbox'
import { buildCsBetaReplyMime, encodeHeader, toBase64Url } from './mime'
import type { CsBetaOutboundFileBytes } from './attachments'

export async function sendCsBetaThreadEmail(opts: {
  to: string
  subject: string | null | undefined
  body: string
  gmailThreadId?: string | null
  inReplyTo?: string | null
  attachments?: CsBetaOutboundFileBytes[]
}): Promise<
  | { ok: true; gmailMessageId: string | null; fromEmail: string; subject: string }
  | { ok: false; status: number; error: string }
> {
  const mailbox = await getCsBetaMailboxStatus()
  if (!mailbox.connected || !mailbox.accountId || !mailbox.email) {
    return { ok: false, status: 409, error: mailbox.reason || 'The sending mailbox is not connected.' }
  }

  // Replies get a "Re:" prefix; a brand-new outbound (no thread/in-reply-to)
  // keeps its subject exactly as given.
  const isReply = !!(opts.inReplyTo || opts.gmailThreadId)
  const rawSubject = opts.subject || 'Amazon buyer message'
  const subject = !isReply ? rawSubject : (rawSubject.startsWith('Re:') ? rawSubject : `Re: ${rawSubject}`)
  const from = mailbox.displayName ? `${encodeHeader(mailbox.displayName)} <${mailbox.email}>` : mailbox.email
  const mime = buildCsBetaReplyMime({
    from,
    to: opts.to,
    subject,
    body: opts.body,
    inReplyTo: opts.inReplyTo,
    attachments: opts.attachments,
  })

  try {
    const sent = await sendRawMessage(mailbox.accountId, toBase64Url(mime), opts.gmailThreadId ?? undefined) as { id?: string }
    return { ok: true, gmailMessageId: sent?.id ?? null, fromEmail: mailbox.email, subject }
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) }
  }
}
