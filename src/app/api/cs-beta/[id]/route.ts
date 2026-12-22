/**
 * GET /api/cs-beta/[id] — thread detail, messages, drafts, feedback, order context.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { loadCsBetaOrderContext } from '@/lib/cs-beta/order-context'
import { serializeAttachments } from '@/lib/cs-beta/serialize'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'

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
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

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
    },
    orderContext,
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
  })
}
