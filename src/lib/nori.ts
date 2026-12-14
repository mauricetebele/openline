/**
 * Shared NORI (Grok Bot) action sender.
 *
 * Creates a NoriRequest row (status 'pending') and forwards { action, requestId }
 * to the Nori webhook with Authorization: Bearer ${NORI_WEBHOOK_KEY}. On failure
 * the row is marked 'error'. Used by both POST /api/nori (user-triggered) and the
 * refresh-nori cron (timer-triggered).
 *
 * Order-scoped actions (retrieve_labels) pass a context; its fields are appended
 * to the webhook body — { action, requestId, orderId, internalOrderId, totalQty,
 * labelsUploaded } — and context.orderId (the AMAZON order id) is stored on the
 * NoriRequest row. Without a context the body is exactly { action, requestId }.
 */
import { prisma } from '@/lib/prisma'

export const NORI_ACTIONS = ['link', 'unlink', 'status', 'shipstation_refresh', 'retrieve_labels', 'probe_asin_stock'] as const
export type NoriAction = (typeof NORI_ACTIONS)[number]

/** Extra context for scoped actions (appended to the webhook body). */
export interface NoriOrderContext {
  /** Amazon order id, e.g. 112-1234567-1234567 (also stored on NoriRequest.orderId). */
  orderId?: string
  /** Internal DB Order.id. */
  internalOrderId?: string
  totalQty?: number
  labelsUploaded?: number
  /** ASIN for probe_asin_stock (stored on NoriRequest.orderId as the scope key). */
  asin?: string
}

const NORI_WEBHOOK_URL =
  'https://api2.cursor.sh/automations/webhook/bcd4d9ce-c454-531c-a5f9-8168d1e90a33'

export interface NoriSendResult {
  ok: boolean
  request?: { id: string; action: string; status: string; result: string | null; orderId: string | null; createdAt: Date; updatedAt: Date }
  error?: string
  /** HTTP status to surface to a user-facing caller (200/500/502). */
  httpStatus: number
}

export async function sendNoriAction(action: NoriAction, context?: NoriOrderContext): Promise<NoriSendResult> {
  // Checked before creating a NoriRequest so a misconfigured server never
  // leaves orphaned "pending" rows behind.
  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    return { ok: false, error: 'NORI_WEBHOOK_KEY is not configured on the server', httpStatus: 500 }
  }

  const record = await prisma.noriRequest.create({
    data: { action, status: 'pending', orderId: context?.orderId ?? context?.asin ?? null },
  })
  const redact = (s: string) => s.split(key).join('[redacted]')

  const fail = async (error: string): Promise<NoriSendResult> => {
    const safeError = redact(error)
    const updated = await prisma.noriRequest
      .update({ where: { id: record.id }, data: { status: 'error', result: safeError } })
      .catch(() => ({ ...record, status: 'error', result: safeError }))
    return { ok: false, error: safeError, request: updated, httpStatus: 502 }
  }

  let res: Response
  try {
    res = await fetch(NORI_WEBHOOK_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      // Context keys can't override action/requestId (they're re-applied last).
      body: JSON.stringify(context
        ? Object.assign({ action, requestId: record.id }, context, { action, requestId: record.id })
        : { action, requestId: record.id }),
      cache: 'no-store',
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return fail(`Could not reach Nori webhook: ${msg}`)
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const snippet = redact(text).slice(0, 300)
    return fail(`Nori webhook returned ${res.status}${snippet ? `: ${snippet}` : ''}`)
  }

  return { ok: true, request: record, httpStatus: 200 }
}
