/**
 * Shared NORI (Grok Bot) action sender.
 *
 * Creates a NoriRequest row (status 'pending') and forwards { action, requestId }
 * to the Nori webhook with Authorization: Bearer ${NORI_WEBHOOK_KEY}. On failure
 * the row is marked 'error'. Used by both POST /api/nori (user-triggered) and the
 * refresh-nori cron (timer-triggered).
 */
import { prisma } from '@/lib/prisma'

export type NoriAction = 'link' | 'unlink' | 'status' | 'shipstation_refresh'

const NORI_WEBHOOK_URL =
  'https://api2.cursor.sh/automations/webhook/bcd4d9ce-c454-531c-a5f9-8168d1e90a33'

export interface NoriSendResult {
  ok: boolean
  request?: { id: string; action: string; status: string; result: string | null; createdAt: Date; updatedAt: Date }
  error?: string
  /** HTTP status to surface to a user-facing caller (200/500/502). */
  httpStatus: number
}

export async function sendNoriAction(action: NoriAction): Promise<NoriSendResult> {
  // Checked before creating a NoriRequest so a misconfigured server never
  // leaves orphaned "pending" rows behind.
  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    return { ok: false, error: 'NORI_WEBHOOK_KEY is not configured on the server', httpStatus: 500 }
  }

  const record = await prisma.noriRequest.create({ data: { action, status: 'pending' } })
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
      body: JSON.stringify({ action, requestId: record.id }),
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
