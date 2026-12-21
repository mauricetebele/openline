/**
 * Nori "retrieve_labels" trigger + order lookup helpers shared by
 * POST /api/orders/[orderId]/retrieve-labels, POST /api/nori and /api/nori/labels.
 */
import { prisma } from '@/lib/prisma'
import { sendNoriAction, type NoriSendResult } from '@/lib/nori'
import { labelUploadBlocker } from '@/lib/labels/eligibility'
import { totalQtyOf } from '@/lib/labels/save-upload'

/** A pending retrieve_labels request younger than this is reused instead of re-sent. */
export const RETRIEVE_DEDUPE_MS = 15 * 60_000

const ORDER_SELECT = {
  id: true, amazonOrderId: true, accountId: true, orderSource: true, fulfillmentChannel: true,
  workflowStatus: true, orderStatus: true, purchaseDate: true,
  items: { select: { quantityOrdered: true } },
} as const

/**
 * Resolve an Amazon order id to one Order. The same Amazon id can exist under
 * several accounts; prefer the unshipped (PROCESSING) one, else the newest.
 */
export async function findAmazonOrder(amazonOrderId: string) {
  const matches = await prisma.order.findMany({
    where: { amazonOrderId, orderSource: 'amazon' },
    select: ORDER_SELECT,
    orderBy: { purchaseDate: 'desc' },
  })
  return matches.find(o => o.workflowStatus === 'PROCESSING') ?? matches[0] ?? null
}

export function latestRetrieveRequest(amazonOrderId: string) {
  return prisma.noriRequest.findFirst({
    where: { action: 'retrieve_labels', orderId: amazonOrderId },
    orderBy: { createdAt: 'desc' },
  })
}

export type RetrieveResult =
  | { ok: true; deduped: boolean; request: NonNullable<NoriSendResult['request']>; totalQty: number; uploaded: number }
  | { ok: false; error: string; httpStatus: number; request?: NoriSendResult['request'] }

/**
 * Ask Nori to reprint every Buy Shipping label for the order in Seller Central
 * and upload them to POST /api/nori/labels. Guarded to Amazon MFN unshipped
 * orders; deduped against a pending request from the last 15 minutes.
 * If Seller Central shipped all units on fewer packages than totalQty (e.g.
 * qty 2 in one "1 OF 1" package), Nori should send `labelsNeeded` with the
 * upload so the order finalizes on that many labels.
 */
export async function requestLabelRetrieval(
  internalOrderId: string,
  actor: { dbId?: string | null; email?: string | null },
): Promise<RetrieveResult> {
  const order = await prisma.order.findUnique({ where: { id: internalOrderId }, select: ORDER_SELECT })
  if (!order) return { ok: false, error: 'Order not found', httpStatus: 404 }
  const blocker = labelUploadBlocker(order)
  if (blocker) return { ok: false, error: blocker, httpStatus: 409 }

  const totalQty = totalQtyOf(order.items)
  const uploaded = await prisma.orderLabelUpload.count({ where: { orderId: order.id } })
  if (totalQty > 0 && uploaded >= totalQty) {
    return { ok: false, error: `All ${totalQty} label(s) are already uploaded for this order.`, httpStatus: 409 }
  }

  const recent = await prisma.noriRequest.findFirst({
    where: {
      action: 'retrieve_labels', orderId: order.amazonOrderId, status: 'pending',
      createdAt: { gte: new Date(Date.now() - RETRIEVE_DEDUPE_MS) },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (recent) return { ok: true, deduped: true, request: recent, totalQty, uploaded }

  const result = await sendNoriAction('retrieve_labels', {
    orderId: order.amazonOrderId,
    internalOrderId: order.id,
    totalQty,
    labelsUploaded: uploaded,
  })

  // Audit the trigger so retrieval requests are traceable (best-effort).
  try {
    await prisma.auditEvent.create({
      data: {
        entityType: 'order', entityId: order.id, action: 'label_retrieval_requested',
        actorId: actor.dbId ?? null, actorLabel: actor.email ?? 'unknown',
        after: {
          amazonOrderId: order.amazonOrderId, accountId: order.accountId, totalQty,
          labelsUploaded: uploaded, noriRequestId: result.request?.id ?? null,
          dispatched: result.ok, ...(result.ok ? {} : { error: result.error ?? null }),
        },
      },
    })
  } catch { /* best-effort */ }

  if (!result.ok || !result.request) {
    return { ok: false, error: result.error ?? 'Failed to send request to Nori', httpStatus: result.httpStatus, request: result.request }
  }
  return { ok: true, deduped: false, request: result.request, totalQty, uploaded }
}
