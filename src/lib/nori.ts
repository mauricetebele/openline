/**
 * Shared NORI (Grok Bot) action sender.
 *
 * Creates a NoriRequest row (status 'pending') and forwards { action, requestId }
 * to the Nori webhook with Authorization: Bearer ${NORI_WEBHOOK_KEY}. On failure
 * the row is marked 'error'. Used by POST /api/nori (user-triggered).
 *
 * Order-scoped actions (retrieve_labels) pass a context; its fields are appended
 * to the webhook body — { action, requestId, orderId, internalOrderId, totalQty,
 * labelsUploaded } — and context.orderId (the AMAZON order id) is stored on the
 * NoriRequest row. Without a context the body is exactly { action, requestId }.
 */
import { prisma } from '@/lib/prisma'

export const NORI_ACTIONS = ['link', 'unlink', 'status', 'shipstation_refresh', 'retrieve_labels', 'probe_asin_stock'] as const
export const NORI_RENEWED_ASIN_ACTIONS = ['renewed_asin_title', 'renewed_asin_submit', 'renewed_asin_refresh', 'renewed_asin_reply'] as const
export const NORI_MFN_RETURN_ACTIONS = ['mfn_return_label_upload'] as const
export type NoriAction = (typeof NORI_ACTIONS)[number] | (typeof NORI_RENEWED_ASIN_ACTIONS)[number] | (typeof NORI_MFN_RETURN_ACTIONS)[number]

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
  /** Renewed ASIN request id (stored on NoriRequest.orderId as the scope key). */
  renewedAsinRequestId?: string
  /** MFN return record id (stored on NoriRequest.orderId as the scope key). */
  mfnReturnId?: string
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

export async function sendNoriAction(
  action: NoriAction,
  context?: NoriOrderContext,
  extra?: Record<string, unknown>,
): Promise<NoriSendResult> {
  // Checked before creating a NoriRequest so a misconfigured server never
  // leaves orphaned "pending" rows behind.
  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    return { ok: false, error: 'NORI_WEBHOOK_KEY is not configured on the server', httpStatus: 500 }
  }

  const record = await prisma.noriRequest.create({
    data: { action, status: 'pending', orderId: context?.orderId ?? context?.asin ?? context?.renewedAsinRequestId ?? context?.mfnReturnId ?? null },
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
      body: JSON.stringify(
        context || extra
          ? Object.assign({ action, requestId: record.id }, context ?? {}, extra ?? {}, { action, requestId: record.id })
          : { action, requestId: record.id },
      ),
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

/** Payload posted to Nori when the owner sends a message in their 1:1 DM. */
export interface NoriChatNotification {
  messageId: string
  conversationId: string
  senderId: string
  senderName: string
  body: string | null
  fileUrl: string | null
  fileName: string | null
  createdAt: string
}

/**
 * Best-effort webhook for an owner → Nori DM. Never throws, never creates a
 * NoriRequest row. Missing NORI_WEBHOOK_KEY is logged and skipped.
 */
export async function notifyNoriChat(payload: NoriChatNotification): Promise<void> {
  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    console.error('[nori-chat] NORI_WEBHOOK_KEY is not configured on the server')
    return
  }

  const redact = (s: string) => s.split(key).join('[redacted]')

  try {
    const res = await fetch(NORI_WEBHOOK_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'chat_message',
        messageId: payload.messageId,
        conversationId: payload.conversationId,
        senderId: payload.senderId,
        senderName: payload.senderName,
        body: payload.body,
        fileUrl: payload.fileUrl,
        fileName: payload.fileName,
        createdAt: payload.createdAt,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(5_000),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      const snippet = redact(text).slice(0, 300)
      console.error(`[nori-chat] Nori webhook returned ${res.status}${snippet ? `: ${snippet}` : ''}`)
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error('[nori-chat] Could not reach Nori webhook:', redact(msg))
  }
}
