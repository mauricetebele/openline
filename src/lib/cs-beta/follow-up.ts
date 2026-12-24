/**
 * Admin follow-up: send an extra outbound message on an existing CS Beta
 * thread even when there is no unanswered buyer message.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import {
  loadOutboundAttachmentBytes,
  validateOutboundAttachments,
  type CsBetaAttachment,
  type CsBetaOutboundFileBytes,
} from './attachments'
import { serializeAttachments } from './serialize'
import { sendCsBetaThreadEmail } from './outbound'

export async function sendCsBetaFollowUp(opts: {
  threadId: string
  body: string
  attachments?: CsBetaAttachment[]
  reportedBy: string
}): Promise<
  | { ok: true; gmailMessageId: string | null }
  | { ok: false; status: number; error: string }
> {
  const body = opts.body.trim()
  if (!body) return { ok: false, status: 400, error: 'Message text is required.' }

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: opts.threadId },
    include: {
      messages: { orderBy: { receivedAt: 'desc' }, take: 20 },
    },
  })
  if (!thread) return { ok: false, status: 404, error: 'Thread not found' }
  if (thread.isSample) return { ok: false, status: 409, error: 'Sample threads are never sent to a buyer.' }
  if (!thread.replyToAddress?.trim()) {
    return { ok: false, status: 409, error: 'No buyer reply-to address is stored on this thread.' }
  }

  const attachments = opts.attachments ?? []
  if (attachments.length) {
    const check = validateOutboundAttachments(attachments.map(a => ({
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
    })))
    if (!check.ok) return { ok: false, status: 400, error: check.error }
    if (attachments.some(a => !a.url)) {
      return { ok: false, status: 400, error: 'One or more attachments failed to upload. Remove them and try again.' }
    }
  }

  let attachmentBytes: CsBetaOutboundFileBytes[] = []
  try {
    attachmentBytes = await Promise.all(attachments.map(loadOutboundAttachmentBytes))
  } catch (err) {
    return { ok: false, status: 502, error: err instanceof Error ? err.message : String(err) }
  }

  const lastInbound = thread.messages.find(m => m.direction === 'INBOUND')
  const lastWithRfc = thread.messages.find(m => m.rfcMessageId)
  const sent = await sendCsBetaThreadEmail({
    to: thread.replyToAddress,
    subject: thread.subject,
    body,
    gmailThreadId: thread.gmailThreadId,
    inReplyTo: lastInbound?.rfcMessageId || lastWithRfc?.rfcMessageId,
    attachments: attachmentBytes,
  })
  if (!sent.ok) return sent

  const now = new Date()
  await prisma.$transaction([
    prisma.csBetaMessage.create({
      data: {
        threadId: thread.id,
        gmailMessageId: sent.gmailMessageId || `local-followup-${thread.id}-${Date.now()}`,
        gmailThreadId: thread.gmailThreadId,
        direction: 'OUTBOUND',
        sender: sent.fromEmail,
        replyTo: thread.replyToAddress,
        subject: sent.subject,
        bodyText: body,
        receivedAt: now,
        kind: 'FOLLOW_UP',
        attachments: attachments.length ? attachments as unknown as Prisma.InputJsonValue : undefined,
      },
    }),
    prisma.csBetaThread.update({
      where: { id: thread.id },
      data: { lastMessageAt: now },
    }),
  ])

  return { ok: true, gmailMessageId: sent.gmailMessageId }
}

export function parseFollowUpAttachments(value: unknown): CsBetaAttachment[] {
  return serializeAttachments(value)
}
