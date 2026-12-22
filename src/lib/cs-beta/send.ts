/**
 * Send an admin-approved CS Beta reply as a Gmail reply to the buyer's Amazon
 * alias. Hard-gated: never sends unless CS_BETA_SEND_ENABLED=true, the thread
 * is APPROVED, it is not sample data, and an approved response exists.
 *
 * This path is for Maximus (or a later operator action). Development and
 * testing must leave CS_BETA_SEND_ENABLED unset/false so no buyer email goes out.
 */
import { prisma } from '@/lib/prisma'
import { sendRawMessage } from '@/lib/email/google'
import { csBetaMailbox, evaluateSendGate } from './send-gate'

function encodeHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7F]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function toBase64Url(mime: string): string {
  return Buffer.from(mime, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function sendApprovedCsBetaReply(threadId: string, reportedBy: string) {
  const thread = await prisma.csBetaThread.findUnique({
    where: { id: threadId },
    include: {
      messages: { orderBy: { receivedAt: 'desc' }, take: 20 },
    },
  })
  if (!thread) return { ok: false as const, status: 404, error: 'Thread not found' }

  const gate = evaluateSendGate(thread)
  if (!gate.ok) {
    await prisma.csBetaSendAttempt.create({
      data: { threadId, status: 'BLOCKED', error: gate.reason, reportedBy },
    })
    return { ok: false as const, status: 409, error: gate.reason }
  }

  const mailbox = csBetaMailbox()
  const account = await prisma.emailAccount.findFirst({
    where: { email: { equals: mailbox, mode: 'insensitive' }, active: true },
    select: { id: true, email: true, displayName: true },
  })
  if (!account) {
    const error = `Mailbox ${mailbox} is not connected in Openline Mail. Connect it before sending.`
    await prisma.csBetaSendAttempt.create({
      data: { threadId, status: 'FAILED', error, reportedBy },
    })
    await prisma.csBetaThread.update({ where: { id: threadId }, data: { status: 'SEND_FAILED' } })
    return { ok: false as const, status: 409, error }
  }

  const lastInbound = thread.messages.find(m => m.direction === 'INBOUND')
  const subject = thread.subject?.startsWith('Re:') ? thread.subject : `Re: ${thread.subject || 'Amazon buyer message'}`
  const from = account.displayName ? `${encodeHeader(account.displayName)} <${account.email}>` : account.email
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
    const sent = await sendRawMessage(account.id, toBase64Url(mime), thread.gmailThreadId ?? undefined) as { id?: string }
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
          sender: account.email,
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
    await prisma.csBetaSendAttempt.create({
      data: { threadId, status: 'FAILED', error, reportedBy },
    })
    await prisma.csBetaThread.update({ where: { id: threadId }, data: { status: 'SEND_FAILED' } })
    return { ok: false as const, status: 502, error }
  }
}
