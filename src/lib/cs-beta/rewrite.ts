/**
 * Admin-requested CS Beta rewrite: sign and POST a webhook so Maximus rewrites
 * the current proposed response using the reviewer's written instructions.
 * Uses the same Stripe-style HMAC-SHA256 X-Openline-Signature pattern as ingest.
 */
import { createHmac } from 'crypto'

export const CS_BETA_REWRITE_EVENT = 'cs_beta.rewrite_requested'
export const CS_BETA_REWRITE_TIMEOUT_MS = 15_000
export const CS_BETA_REWRITE_STALE_MS = 3 * 60_000
export const CS_BETA_REWRITE_INSTRUCTIONS_MAX = 4000

export type CsBetaRewriteWebhookConfig =
  | { ok: true; url: string; secret: string }
  | { ok: false; error: string }

export function readCsBetaRewriteWebhookConfig(
  env: Record<string, string | undefined> = process.env,
): CsBetaRewriteWebhookConfig {
  const url = env.MAXIMUS_CS_BETA_REWRITE_WEBHOOK_URL?.trim()
  const secret = env.MAXIMUS_CS_BETA_REWRITE_WEBHOOK_SECRET?.trim()
  if (!url || !secret) {
    return {
      ok: false,
      error: 'CS Beta rewrite webhook is not configured. Set MAXIMUS_CS_BETA_REWRITE_WEBHOOK_URL and MAXIMUS_CS_BETA_REWRITE_WEBHOOK_SECRET.',
    }
  }
  return { ok: true, url, secret }
}

export function buildCsBetaRewriteBody(opts: {
  threadId: string
  instructions: string
  currentProposedResponse: string
  requestedBy: string
  requestedAt?: Date
}): string {
  const requestedAt = opts.requestedAt ?? new Date()
  return JSON.stringify({
    event: CS_BETA_REWRITE_EVENT,
    threadId: opts.threadId,
    instructions: opts.instructions,
    currentProposedResponse: opts.currentProposedResponse,
    requestedBy: opts.requestedBy,
    requestedAt: requestedAt.toISOString(),
  })
}

/** Stripe-style HMAC: HMAC-SHA256(secret, `${t}.${body}`) as hex. */
export function signCsBetaRewriteBody(secret: string, body: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')
  return `t=${t},v1=${v1}`
}

export function isCsBetaRewritePending(
  thread: { rewriteStatus?: string | null; rewriteRequestedAt?: Date | string | null },
  nowMs = Date.now(),
): boolean {
  if (thread.rewriteStatus !== 'PENDING') return false
  if (!thread.rewriteRequestedAt) return true
  const requestedAt = new Date(thread.rewriteRequestedAt).getTime()
  if (Number.isNaN(requestedAt)) return true
  return nowMs - requestedAt < CS_BETA_REWRITE_STALE_MS
}

export async function triggerCsBetaRewriteWebhook(opts: {
  url: string
  secret: string
  threadId: string
  instructions: string
  currentProposedResponse: string
  requestedBy: string
  fetchImpl?: typeof fetch
  now?: Date
}): Promise<{ ok: true; requestedAt: string } | { ok: false; error: string }> {
  const requestedAt = opts.now ?? new Date()
  const body = buildCsBetaRewriteBody({
    threadId: opts.threadId,
    instructions: opts.instructions,
    currentProposedResponse: opts.currentProposedResponse,
    requestedBy: opts.requestedBy,
    requestedAt,
  })
  const signature = signCsBetaRewriteBody(opts.secret, body, requestedAt.getTime())
  const fetchImpl = opts.fetchImpl ?? fetch

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CS_BETA_REWRITE_TIMEOUT_MS)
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
      return { ok: false, error: `Maximus rewrite webhook returned HTTP ${res.status}.` }
    }
    return { ok: true, requestedAt: requestedAt.toISOString() }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    return {
      ok: false,
      error: aborted
        ? 'Maximus rewrite webhook timed out.'
        : 'Could not reach the Maximus rewrite webhook.',
    }
  } finally {
    clearTimeout(timer)
  }
}
