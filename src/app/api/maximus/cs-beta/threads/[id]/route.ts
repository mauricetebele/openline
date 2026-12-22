/**
 * GET /api/maximus/cs-beta/threads/[id]
 * Full thread for Maximus: messages, drafts, feedback, order context.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { loadCsBetaOrderContext } from '@/lib/cs-beta/order-context'
import { serializeAttachments } from '@/lib/cs-beta/serialize'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    include: {
      messages: { orderBy: { receivedAt: 'asc' } },
      drafts: { orderBy: { createdAt: 'desc' }, take: 20 },
      feedback: { orderBy: { createdAt: 'desc' } },
      sendAttempts: { orderBy: { sentAt: 'desc' }, take: 10 },
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  const orderContext = await loadCsBetaOrderContext(thread.amazonOrderId)
  return NextResponse.json({
    thread: {
      ...thread,
      outboundAttachments: serializeAttachments(thread.outboundAttachments),
      messages: thread.messages.map(m => ({ ...m, attachments: serializeAttachments(m.attachments) })),
    },
    orderContext,
  })
}
