/**
 * GET /api/cs-beta/[id] — thread detail, messages, drafts, feedback, order context.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { loadCsBetaOrderContext } from '@/lib/cs-beta/order-context'
import { serializeAttachments } from '@/lib/cs-beta/serialize'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { CS_BETA_REWRITE_STALE_MS } from '@/lib/cs-beta/rewrite'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    include: {
      messages: { orderBy: { receivedAt: 'asc' } },
      drafts: { orderBy: { createdAt: 'desc' }, take: 10 },
      feedback: { orderBy: { createdAt: 'desc' } },
      sendAttempts: { orderBy: { sentAt: 'desc' }, take: 10 },
      escalations: { where: { archivedAt: null }, orderBy: { createdAt: 'desc' }, take: 1 },
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  if (
    thread.rewriteStatus === 'PENDING'
    && thread.rewriteRequestedAt
    && Date.now() - thread.rewriteRequestedAt.getTime() >= CS_BETA_REWRITE_STALE_MS
  ) {
    const staleError = 'Maximus did not post a rewritten draft in time. You can send the rewrite request again.'
    await prisma.csBetaThread.update({
      where: { id: thread.id },
      data: { rewriteStatus: 'FAILED', rewriteError: staleError },
    })
    thread.rewriteStatus = 'FAILED'
    thread.rewriteError = staleError
  }

  const [orderContext, mailbox] = await Promise.all([
    loadCsBetaOrderContext(thread.amazonOrderId),
    getCsBetaMailboxStatus(),
  ])

  return NextResponse.json({
    thread: {
      ...thread,
      outboundAttachments: serializeAttachments(thread.outboundAttachments),
      messages: thread.messages.map(m => ({
        ...m,
        attachments: serializeAttachments(m.attachments),
      })),
      activeEscalation: thread.escalations[0]
        ? {
            id: thread.escalations[0].id,
            note: thread.escalations[0].note,
            escalatedByName: thread.escalations[0].escalatedByName,
            escalatedByEmail: thread.escalations[0].escalatedByEmail,
            createdAt: thread.escalations[0].createdAt,
          }
        : null,
      escalations: undefined,
    },
    orderContext,
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
  })
}
