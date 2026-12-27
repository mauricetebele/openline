/**
 * Send an admin-approved CS Beta reply as a Gmail reply to the buyer's Amazon
 * alias, from the connected maximus mailbox. Sample threads, rejected drafts,
 * and a reply that was already sent for the current buyer turn are never sent.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from './mailbox'
import { currentReplyAlreadySent, evaluateSendGate } from './send-gate'
import { serializeAttachments } from './serialize'
import {
  loadOutboundAttachmentBytes,
  validateOutboundAttachments,
  type CsBetaOutboundFileBytes,
} from './attachments'
import { buildCsBetaReplyMime, encodeHeader, toBase64Url } from './mime'

async function markFailed(threadId: string, error: string, reportedBy: string) {
  await prisma.csBetaSendAttempt.create({
    data: { threadId, status: 'FAILED', error, reportedBy },
  })
  await prisma.csBetaThread.update({ where: { id: threadId }, data: { status: 'SEND_FAILED' } })
}

export async function sendApprovedCsBetaReply(threadId: string, reportedBy: string) {
  const thread = await prisma.csBetaThread.findUnique({
    where: { id: threadId },
    include: {
      messages: {
        where: { direction: 'INBOUND' },
        orderBy: { receivedAt: 'desc' },
        take: 1,
      },
      sendAttempts: { where: { status: 'SENT' }, orderBy: { sentAt: 'desc' }, take: 1 },
    },
  })
  if (!thread) return { ok: false as const, status: 404, error: 'Thread not found' }

  const lastInbound = thread.messages[0]
  const gate = evaluateSendGate({
    ...thread,
    alreadySent: currentReplyAlreadySent({
      latestInboundAt: lastInbound?.receivedAt,
      lastSentAt: thread.sendAttempts[0]?.sentAt,
    }),
  })
  if (!gate.ok) {
    await prisma.csBetaSendAttempt.create({
      data: { threadId, status: 'BLOCKED', error: gate.reason, reportedBy },
    })
    return { ok: false as const, status: 409, error: gate.reason, skipped: thread.isSample }
  }

  const mailbox = await getCsBetaMailboxStatus()
  if (!mailbox.connected || !mailbox.accountId) {
    const error = mailbox.reason || 'The sending mailbox is not connected.'
    await markFailed(threadId, error, reportedBy)
    return { ok: false as const, status: 409, error }
  }

  const queued = serializeAttachments(thread.outboundAttachments)
  if (queued.length) {
    const check = validateOutboundAttachments(queued.map(a => ({
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
    })))
    if (!check.ok) {
      await markFailed(threadId, check.error, reportedBy)
      return { ok: false as const, status: 400, error: check.error }
    }
  }

  let attachmentBytes: CsBetaOutboundFileBytes[] = []
  try {
    attachmentBytes = await Promise.all(queued.map(loadOutboundAttachmentBytes))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await markFailed(threadId, error, reportedBy)
    return { ok: false as const, status: 502, error }
  }

  const subject = thread.subject?.startsWith('Re:') ? thread.subject : `Re: ${thread.subject || 'Amazon buyer message'}`
  const from = mailbox.displayName ? `${encodeHeader(mailbox.displayName)} <${mailbox.email}>` : mailbox.email!
  const body = thread.approvedResponse!.trim()
  const mime = buildCsBetaReplyMime({
    from,
    to: thread.replyToAddress,
    subject,
    body,
    inReplyTo: lastInbound?.rfcMessageId,
    attachments: attachmentBytes,
  })

  try {
    const sent = await sendRawMessage(mailbox.accountId, toBase64Url(mime), thread.gmailThreadId ?? undefined) as { id?: string }
    const gmailMessageId = sent?.id ?? null
    await prisma.$transaction([
      prisma.csBetaSendAttempt.create({
        data: { threadId, status: 'SENT', gmailMessageId, reportedBy },
      }),
      prisma.csBetaThread.update({
        where: { id: threadId },
        data: {
          status: 'SENT',
          rewriteStatus: null,
          rewriteInstructions: null,
          rewriteRequestedAt: null,
          rewriteRequestedBy: null,
          rewriteError: null,
        },
      }),
      prisma.csBetaMessage.create({
        data: {
          threadId,
          gmailMessageId: gmailMessageId || `local-sent-${threadId}-${Date.now()}`,
          gmailThreadId: thread.gmailThreadId,
          direction: 'OUTBOUND',
          sender: mailbox.email!,
          replyTo: thread.replyToAddress,
          subject,
          bodyText: body,
          receivedAt: new Date(),
          attachments: queued.length ? queued as unknown as Prisma.InputJsonValue : undefined,
        },
      }),
    ])
    return { ok: true as const, gmailMessageId }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await markFailed(threadId, error, reportedBy)
    return { ok: false as const, status: 502, error }
  }
}
