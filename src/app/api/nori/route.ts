/**
 * POST /api/nori — forward an action to the Nori (Grok Bot) webhook.
 *
 * Body: { action: 'link' | 'unlink' | 'status' | 'shipstation_refresh' }
 *     | { action: 'retrieve_labels', orderId: string }   // orderId = AMAZON order id
 *
 * retrieve_labels goes through the same guarded/deduped path as
 * POST /api/orders/[orderId]/retrieve-labels (src/lib/labels/retrieve.ts).
 *
 * Each call records a NoriRequest row (status 'pending') and forwards
 * { action, requestId } to the webhook. Nori later reports the outcome via
 * POST /api/nori/result. If the webhook call fails, the row is marked 'error'.
 *
 * The webhook Bearer key is read server-side from NORI_WEBHOOK_KEY and is
 * never returned to the client.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getAuthUser } from '@/lib/get-auth-user'
import { sendNoriAction, NORI_ACTIONS } from '@/lib/nori'
import { findAmazonOrder, requestLabelRetrieval } from '@/lib/labels/retrieve'

export const dynamic = 'force-dynamic'

const SUCCESS_MESSAGE = 'Request sent to Nori, results will show up in your Grok Bot chat'

const bodySchema = z.object({
  action: z.enum(NORI_ACTIONS),
  orderId: z.string().trim().min(1).max(100).optional(),
}).superRefine((b, ctx) => {
  if (b.action === 'retrieve_labels' && !b.orderId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['orderId'], message: 'orderId (Amazon order id) is required for retrieve_labels' })
  }
})

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid action', issues: parsed.error.issues }, { status: 400 })
  }

  if (parsed.data.action === 'retrieve_labels') {
    const order = await findAmazonOrder(parsed.data.orderId!)
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    const r = await requestLabelRetrieval(order.id, user)
    if (!r.ok) return NextResponse.json({ error: r.error, request: r.request }, { status: r.httpStatus })
    return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE, request: r.request, deduped: r.deduped })
  }

  const result = await sendNoriAction(parsed.data.action)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: result.request }, { status: result.httpStatus })
  }

  return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE, request: result.request })
}
