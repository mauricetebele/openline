/**
 * Auto-reply a holdover message when a buyer email is ingested during an
 * active holdover window. Failures never throw into ingest.
 */
import { prisma } from '@/lib/prisma'
import {
  alreadySentHoldoverForWindow,
  evaluateHoldoverStatus,
  renderHoldoverTemplate,
} from './holdover'
import { loadHoldoverConfig } from './holdover-store'
import { sendCsBetaThreadEmail } from './outbound'

export type HoldoverIngestResult = {
  attempted: boolean
  sent: boolean
  skipped?: string
  error?: string
  windowKey?: string
  messageId?: string
}

export async function maybeSendCsBetaHoldover(opts: {
  threadId: string
  isSample: boolean
  buyerName: string | null
  replyToAddress: string
  subject: string | null
  gmailThreadId: string | null
  rfcMessageId: string | null
  receivedAt: Date
}): Promise<HoldoverIngestResult> {
  if (opts.isSample) {
    return { attempted: false, sent: false, skipped: 'sample' }
  }

  try {
    const { settings, customWindows } = await loadHoldoverConfig()
    const status = evaluateHoldoverStatus({
      now: opts.receivedAt,
      settings,
      customWindows,
    })
    if (!settings.enabled) return { attempted: false, sent: false, skipped: 'disabled' }
    if (!status.active || !status.window) return { attempted: false, sent: false, skipped: 'inactive' }

    const windowKey = status.window.key
    const thread = await prisma.csBetaThread.findUnique({
      where: { id: opts.threadId },
      select: { lastHoldoverWindowKey: true, status: true },
    })
    if (!thread) return { attempted: false, sent: false, skipped: 'missing-thread' }
    if (alreadySentHoldoverForWindow(thread.lastHoldoverWindowKey, windowKey)) {
      return { attempted: false, sent: false, skipped: 'duplicate', windowKey }
    }

    const claimed = await prisma.csBetaThread.updateMany({
      where: {
        id: opts.threadId,
        OR: [
          { lastHoldoverWindowKey: null },
          { lastHoldoverWindowKey: { not: windowKey } },
        ],
      },
      data: { lastHoldoverWindowKey: windowKey },
    })
    if (claimed.count === 0) {
      return { attempted: false, sent: false, skipped: 'duplicate', windowKey }
    }

    const body = renderHoldoverTemplate(settings.messageTemplate, opts.buyerName)
    const sent = await sendCsBetaThreadEmail({
      to: opts.replyToAddress,
      subject: opts.subject,
      body,
      gmailThreadId: opts.gmailThreadId,
      inReplyTo: opts.rfcMessageId,
    })

    if (!sent.ok) {
      await prisma.csBetaThread.updateMany({
        where: { id: opts.threadId, lastHoldoverWindowKey: windowKey },
        data: { lastHoldoverWindowKey: thread.lastHoldoverWindowKey },
      })
      console.error('[cs-beta holdover] send failed:', sent.error)
      return { attempted: true, sent: false, error: sent.error, windowKey }
    }

    const now = new Date()
    const message = await prisma.csBetaMessage.create({
      data: {
        threadId: opts.threadId,
        gmailMessageId: sent.gmailMessageId || `local-holdover-${opts.threadId}-${Date.now()}`,
        gmailThreadId: opts.gmailThreadId,
        direction: 'OUTBOUND',
        sender: sent.fromEmail,
        replyTo: opts.replyToAddress,
        subject: sent.subject,
        bodyText: body,
        receivedAt: now,
        kind: 'HOLDOVER',
      },
    })
    await prisma.csBetaThread.update({
      where: { id: opts.threadId },
      data: {
        lastHoldoverSentAt: now,
        lastMessageAt: now,
        status: 'NEEDS_REVIEW',
      },
    })
    return { attempted: true, sent: true, windowKey, messageId: message.id }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    console.error('[cs-beta holdover] unexpected failure:', err)
    return { attempted: true, sent: false, error }
  }
}
