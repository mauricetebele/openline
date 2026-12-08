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
import { sendNoriAction } from '@/lib/nori'

export const dynamic = 'force-dynamic'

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

  const result = await sendNoriAction(parsed.data.action)
  if (!result.ok) {
    return NextResponse.json({ error: result.error, request: result.request }, { status: result.httpStatus })
  }

  return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE, request: result.request })
}
