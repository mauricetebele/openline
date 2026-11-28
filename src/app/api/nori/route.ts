/**
 * POST /api/nori — forward an action to the Nori (Grok Bot) webhook.
 *
 * Body: { action: 'link' | 'unlink' | 'status' | 'shipstation_refresh' }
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
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const NORI_WEBHOOK_URL =
  'https://api2.cursor.sh/automations/webhook/bcd4d9ce-c454-531c-a5f9-8168d1e90a33'

const SUCCESS_MESSAGE = 'Request sent to Nori, results will show up in your Grok Bot chat'

const bodySchema = z.object({
  action: z.enum(['link', 'unlink', 'status', 'shipstation_refresh']),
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

  // Checked before creating a NoriRequest so a misconfigured server never
  // leaves orphaned "pending" rows behind.
  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    return NextResponse.json({ error: 'NORI_WEBHOOK_KEY is not configured on the server' }, { status: 500 })
  }

  const record = await prisma.noriRequest.create({
    data: { action: parsed.data.action, status: 'pending' },
  })

  const redact = (s: string) => s.split(key).join('[redacted]')

  const fail = async (error: string) => {
    const safeError = redact(error)
    const updated = await prisma.noriRequest
      .update({ where: { id: record.id }, data: { status: 'error', result: safeError } })
      .catch(() => ({ ...record, status: 'error', result: safeError }))
    return NextResponse.json({ error: safeError, request: updated }, { status: 502 })
  }

  let res: Response
  try {
    res = await fetch(NORI_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: parsed.data.action, requestId: record.id }),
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

  return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE, request: record })
}
