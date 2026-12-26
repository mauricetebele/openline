/**
 * GET /api/orders/[orderId]/cs-thread
 * The customer-service back-and-forth (Maximus / CS Beta) for this order, matched
 * by the order's Amazon Order ID. Returns each thread's messages oldest→newest so
 * the order view can show the conversation in an expandable panel.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

interface Attachment { filename?: string; url?: string }

export async function GET(_req: Request, { params }: { params: { orderId: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: { amazonOrderId: true },
  })
  if (!order?.amazonOrderId) return NextResponse.json({ amazonOrderId: null, threads: [] })

  const threads = await prisma.csBetaThread.findMany({
    where: { amazonOrderId: order.amazonOrderId, isSample: false },
    orderBy: { lastMessageAt: 'desc' },
    select: {
      id: true, buyerAlias: true, buyerName: true, subject: true, status: true, summary: true,
      messages: {
        orderBy: { receivedAt: 'asc' },
        select: { id: true, direction: true, sender: true, bodyText: true, receivedAt: true, kind: true, attachments: true },
      },
    },
  })

  return NextResponse.json({
    amazonOrderId: order.amazonOrderId,
    threads: threads.map(t => ({
      id: t.id, buyerAlias: t.buyerAlias, buyerName: t.buyerName, subject: t.subject, status: t.status, summary: t.summary,
      messages: t.messages.map(m => ({
        id: m.id,
        direction: m.direction,
        sender: m.sender,
        bodyText: m.bodyText,
        receivedAt: m.receivedAt.toISOString(),
        kind: m.kind,
        attachments: Array.isArray(m.attachments) ? (m.attachments as Attachment[]).map(a => ({ filename: a?.filename ?? 'file', url: a?.url ?? '' })).filter(a => a.url) : [],
      })),
    })),
  })
}
