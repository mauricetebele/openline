/**
 * Dispatch Renewed ASIN jobs to Nori using the same webhook path as other
 * button jobs (retrieve_labels / probe_asin_stock).
 */
import { sendNoriAction, type NoriSendResult } from '@/lib/nori'
import { prisma } from '@/lib/prisma'
import { parseDifferences, type RenewedAsinDifference } from './types'
import { appendNoriDispatchEvent, getRenewedAsinRequest } from './store'

export const RENEWED_ASIN_NORI_ACTIONS = ['renewed_asin_title', 'renewed_asin_submit', 'renewed_asin_refresh', 'renewed_asin_reply'] as const
export type RenewedAsinNoriAction = (typeof RENEWED_ASIN_NORI_ACTIONS)[number]

export interface RenewedAsinNoriPayload {
  renewedAsinRequestId: string
  referenceAsin: string
  referenceTitle: string
  differences: RenewedAsinDifference[]
  notes: string | null
  upc: string | null
  newTitle: string | null
  imagesFromAsin: string | null
  amazonCaseId: string | null
  status: string | null
  internalSku: string | null
}

export function buildRenewedAsinNoriPayload(request: {
  id: string
  referenceAsin: string
  referenceTitle: string
  differences: unknown
  notes: string | null
  assignedUpc: string | null
  newTitle: string | null
  imagesFromAsin?: string | null
  amazonCaseId?: string | null
  status?: string | null
  internalSku?: string | null
}): RenewedAsinNoriPayload {
  return {
    renewedAsinRequestId: request.id,
    referenceAsin: request.referenceAsin,
    referenceTitle: request.referenceTitle,
    differences: parseDifferences(request.differences),
    notes: request.notes,
    upc: request.assignedUpc,
    newTitle: request.newTitle,
    imagesFromAsin: request.imagesFromAsin ?? null,
    amazonCaseId: request.amazonCaseId ?? null,
    status: request.status ?? null,
    internalSku: request.internalSku ?? null,
  }
}

export function buildRenewedAsinReplyNoriPayload(
  request: Parameters<typeof buildRenewedAsinNoriPayload>[0],
  replyMessage: string,
  replyEventId: string,
): RenewedAsinNoriPayload & { replyMessage: string; replyEventId: string } {
  return {
    ...buildRenewedAsinNoriPayload(request),
    amazonCaseId: request.amazonCaseId ?? null,
    replyMessage,
    replyEventId,
  }
}

export async function dispatchRenewedAsinNoriJob(
  action: RenewedAsinNoriAction,
  requestId: string,
  actorLabel: string,
  actorId?: string | null,
  extra?: Record<string, unknown>,
): Promise<NoriSendResult> {
  const request = await getRenewedAsinRequest(requestId)
  if (!request) return { ok: false, error: 'Request not found', httpStatus: 404 }
  if (action === 'renewed_asin_refresh' && !request.amazonCaseId?.trim()) {
    return { ok: false, error: 'Amazon case ID is required to refresh status', httpStatus: 400 }
  }
  if (action === 'renewed_asin_reply' && !request.amazonCaseId?.trim()) {
    return { ok: false, error: 'Amazon case ID is required to reply', httpStatus: 400 }
  }

  // Reply jobs carry a unique replyEventId, so a pending earlier reply must not
  // swallow a later message.
  if (action !== 'renewed_asin_reply') {
    const pending = await prisma.noriRequest.findFirst({
      where: {
        action,
        orderId: requestId,
        status: 'pending',
        createdAt: { gte: new Date(Date.now() - 15 * 60_000) },
      },
      orderBy: { createdAt: 'desc' },
    })
    if (pending) {
      return { ok: true, request: pending, httpStatus: 200 }
    }
  }

  const payload = {
    ...buildRenewedAsinNoriPayload(request),
    ...(extra ?? {}),
  }
  const result = await sendNoriAction(action, { renewedAsinRequestId: requestId }, payload as unknown as Record<string, unknown>)
  await appendNoriDispatchEvent(requestId, actorLabel, action, result, actorId)
  return result
}
