/**
 * On-demand CS Beta ingest: sign and POST a webhook so Maximus immediately
 * checks maximus@openline.us instead of waiting for the hourly Gmail batch.
 */
import { createHmac } from 'crypto'

export const CS_BETA_INGEST_EVENT = 'cs_beta.ingest_requested'
export const CS_BETA_INGEST_COOLDOWN_MS = 15_000
export const CS_BETA_INGEST_TIMEOUT_MS = 15_000

export type CsBetaIngestWebhookConfig =
  | { ok: true; url: string; secret: string }
  | { ok: false; error: string }

export function readCsBetaIngestWebhookConfig(
  env: Record<string, string | undefined> = process.env,
): CsBetaIngestWebhookConfig {
  const url = env.MAXIMUS_CS_BETA_INGEST_WEBHOOK_URL?.trim()
  const secret = env.MAXIMUS_CS_BETA_INGEST_WEBHOOK_SECRET?.trim()
  if (!url || !secret) {
    return {
      ok: false,
      error: 'CS Beta ingest webhook is not configured. Set MAXIMUS_CS_BETA_INGEST_WEBHOOK_URL and MAXIMUS_CS_BETA_INGEST_WEBHOOK_SECRET.',
    }
  }
  return { ok: true, url, secret }
}

export function buildCsBetaIngestBody(requestedBy: string, requestedAt = new Date()): string {
  return JSON.stringify({
    event: CS_BETA_INGEST_EVENT,
    requestedBy,
    requestedAt: requestedAt.toISOString(),
  })
}

/** Stripe-style HMAC: HMAC-SHA256(secret, `${t}.${body}`) as hex. */
export function signCsBetaIngestBody(secret: string, body: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  return `t=${t},v1=${v1}`
}

let ingestInFlight = false
let lastIngestSuccessAt = 0

export function resetCsBetaIngestGateForTests(): void {
  ingestInFlight = false
  lastIngestSuccessAt = 0
}

export function tryBeginCsBetaIngest(nowMs = Date.now()):
  | { ok: true }
  | { ok: false; status: 409 | 429; error: string } {
  if (ingestInFlight) {
    return { ok: false, status: 409, error: 'An ingest request is already in progress.' }
  }
  const elapsed = nowMs - lastIngestSuccessAt
  if (lastIngestSuccessAt > 0 && elapsed < CS_BETA_INGEST_COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((CS_BETA_INGEST_COOLDOWN_MS - elapsed) / 1000))
    return {
      ok: false,
      status: 429,
      error: `Ingest was just triggered. Wait ${waitSec}s before requesting it again.`,
    }
  }
  ingestInFlight = true
  return { ok: true }
}

export function finishCsBetaIngest(success: boolean, nowMs = Date.now()): void {
  ingestInFlight = false
  if (success) lastIngestSuccessAt = nowMs
}

export async function triggerCsBetaIngestWebhook(opts: {
  url: string
  secret: string
  requestedBy: string
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<{ ok: true; triggeredAt: string } | { ok: false; error: string }> {
  const requestedAt = opts.now ?? new Date()
  const body = buildCsBetaIngestBody(opts.requestedBy, requestedAt)
  const signature = signCsBetaIngestBody(opts.secret, body, requestedAt.getTime())
  const fetchImpl = opts.fetchImpl ?? fetch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CS_BETA_INGEST_TIMEOUT_MS)
  try {
    const res = await fetchImpl(opts.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Openline-Signature': signature,
      },
      body,
      signal: controller.signal,
    })
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, error: `Maximus ingest webhook returned HTTP ${res.status}.` }
    }
    return { ok: true, triggeredAt: requestedAt.toISOString() }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      error: aborted
        ? 'Maximus ingest webhook timed out.'
        : 'Could not reach the Maximus ingest webhook.',
    }
  } finally {
    clearTimeout(timer)
  }
}
