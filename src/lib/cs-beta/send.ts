/**
 * Send an admin-approved CS Beta reply as a Gmail reply to the buyer's Amazon
 * alias, from the connected maximus mailbox. Sample threads, rejected drafts,
 * and already-sent threads are never sent.
 */
import { prisma } from '@/lib/prisma'
import { sendRawMessage } from '@/lib/email/google'
import { getCsBetaMailboxStatus } from './mailbox'
import { evaluateSendGate } from './send-gate'

function encodeHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function toBase64Url(mime: string): string {
  return Buffer.from(mime, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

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
      messages: { orderBy: { receivedAt: 'desc' }, take: 20 },
      sendAttempts: { where: { status: 'SENT' }, take: 1 },
    },
  })
  if (!thread) return { ok: false as const, status: 404, error: 'Thread not found' }

  const gate = evaluateSendGate({
    ...thread,
    alreadySent: thread.sendAttempts.length > 0,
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

  const lastInbound = thread.messages.find(m => m.direction === 'INBOUND')
  const subject = thread.subject?.startsWith('Re:') ? thread.subject : `Re: ${thread.subject || 'Amazon buyer message'}`
  const from = mailbox.displayName ? `${encodeHeader(mailbox.displayName)} <${mailbox.email}>` : mailbox.email!
  const body = thread.approvedResponse!.trim()
  const mime = [
    `From: ${from}`,
    `To: ${thread.replyToAddress}`,
    `Subject: ${encodeHeader(subject)}`,
    ...(lastInbound?.rfcMessageId ? [`In-Reply-To: ${lastInbound.rfcMessageId}`, `References: ${lastInbound.rfcMessageId}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(body, 'utf8').toString('base64'),
  ].join('\r\n')

  try {
    const sent = await sendRawMessage(mailbox.accountId, toBase64Url(mime), thread.gmailThreadId ?? undefined) as { id?: string }
    const gmailMessageId = sent?.id ?? null
    await prisma.$transaction([
      prisma.csBetaSendAttempt.create({
        data: { threadId, status: 'SENT', gmailMessageId, reportedBy },
      }),
      prisma.csBetaThread.update({
        where: { id: threadId },
        data: { status: 'SENT' },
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
