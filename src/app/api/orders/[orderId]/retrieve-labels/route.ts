/**
 * POST /api/orders/[orderId]/retrieve-labels
 *
 * Triggers automated retrieval of an order's shipping label(s) from Amazon
 * "Buy Shipping". The actual retrieval + upload is performed by grokbot, which
 * then POSTs each label PDF to /api/orders/[orderId]/upload-label (the server
 * reformats to 4×6 and advances the order to verification when complete).
 *
 * This endpoint is the in-app trigger the processor presses. It records the
 * request and, if a grokbot webhook is configured (GROKBOT_LABEL_WEBHOOK_URL),
 * notifies it with the order context so it can go fetch + upload the labels.
 * The UI then polls /upload-label for live "(X of N uploaded)" progress.
 *
 * NOTE: the exact grokbot handshake is being finalized with the grokbot team;
 * the webhook payload below is the current contract and may be extended.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { items: { select: { quantityOrdered: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Labels can only be retrieved for Unshipped orders.' }, { status: 409 })
  }

  const totalQty = order.items.reduce((s, i) => s + (i.quantityOrdered ?? 0), 0)

  // Audit the trigger so retrieval requests are traceable.
  try {
    await prisma.auditEvent.create({
      data: {
        entityType: 'order', entityId: order.id, action: 'label_retrieval_requested',
        actorId: user.dbId ?? null, actorLabel: user.email ?? 'unknown',
        after: { amazonOrderId: order.amazonOrderId, accountId: order.accountId, totalQty },
      },
    })
  } catch { /* best-effort */ }

  // Notify grokbot if a webhook is configured. The uploader POSTs labels back to
  // /api/orders/[orderId]/upload-label as it retrieves them.
  // Absolute URL grokbot can POST labels to (prefer configured app URL, else
  // derive from the incoming request origin).
  const base = (process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin).replace(/\/$/, '')
  const uploadUrl = `${base}/api/orders/${order.id}/upload-label`

  const webhook = process.env.GROKBOT_LABEL_WEBHOOK_URL
  let dispatched = false
  if (webhook) {
    try {
      const res = await fetch(webhook, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(process.env.GROKBOT_LABEL_WEBHOOK_SECRET ? { Authorization: `Bearer ${process.env.GROKBOT_LABEL_WEBHOOK_SECRET}` } : {}),
        },
        body: JSON.stringify({
          orderId: order.id,
          amazonOrderId: order.amazonOrderId,
          accountId: order.accountId,
          totalQty,
          uploadUrl,
        }),
      })
      dispatched = res.ok
    } catch { dispatched = false }
  }

  return NextResponse.json({ triggered: true, dispatched, totalQty, webhookConfigured: !!webhook })
}
