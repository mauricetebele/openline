/**
 * /api/orders/[orderId]/retrieve-labels   ([orderId] = internal DB Order.id)
 *
 * POST — the in-app "Retrieve from Amazon" trigger. Sends the Nori (Grok Bot)
 *   action 'retrieve_labels' via sendNoriAction(); Nori opens the order in
 *   Seller Central, reprints every purchased Buy Shipping label and uploads them
 *   to POST /api/nori/labels (which reformats to 4×6 and finalizes the order to
 *   AWAITING_VERIFICATION when uploads reach total qty). Nori then reports its
 *   outcome on the NoriRequest via POST /api/nori/result.
 *
 *   Webhook body: { action: 'retrieve_labels', requestId, orderId (Amazon id),
 *                   internalOrderId, totalQty, labelsUploaded }
 *
 *   Only for Amazon, merchant-fulfilled (fulfillmentChannel !== 'AFN'), unshipped
 *   (workflowStatus PROCESSING) orders — see src/lib/labels/eligibility.ts.
 *   A pending request for the same order from the last 15 min is returned
 *   instead of sending a new one ({ deduped: true }). The request is audited.
 *
 *   (The earlier GROKBOT_LABEL_WEBHOOK_URL ping was removed — Nori's webhook
 *   replaces it.)
 *
 *   200 { ok: true, deduped, request, totalQty, uploaded }
 *   4xx/5xx { ok: false, error, request? }
 *
 * GET — latest retrieve_labels NoriRequest for the order + upload progress, for
 *   UI polling: { ok, request | null, totalQty, uploaded, finalized,
 *   workflowStatus, eligible, labels: [...] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { requestLabelRetrieval, latestRetrieveRequest } from '@/lib/labels/retrieve'
import { listLabelUploads, totalQtyOf } from '@/lib/labels/save-upload'
import { canHaveUploadedLabels } from '@/lib/labels/eligibility'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(
  _req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const result = await requestLabelRetrieval(params.orderId, user)
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error, request: result.request }, { status: result.httpStatus })
  }
  return NextResponse.json(result)
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: {
      id: true, amazonOrderId: true, orderSource: true, fulfillmentChannel: true,
      workflowStatus: true, orderStatus: true, items: { select: { quantityOrdered: true } },
    },
  })
  if (!order) return NextResponse.json({ ok: false, error: 'Order not found' }, { status: 404 })

  const [request, labels] = await Promise.all([
    latestRetrieveRequest(order.amazonOrderId),
    listLabelUploads(order.id),
  ])
  return NextResponse.json({
    ok: true,
    request,
    totalQty: totalQtyOf(order.items),
    uploaded: labels.length,
    finalized: order.workflowStatus !== 'PROCESSING',
    workflowStatus: order.workflowStatus,
    eligible: canHaveUploadedLabels(order),
    labels,
  })
}
