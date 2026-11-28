/**
 * POST /api/nori — forward an action to the Nori (Grok Bot) webhook.
 *
 * Body: { action: 'link' | 'unlink' | 'status' | 'shipstation_refresh' }
 *
 * The webhook Bearer key is read server-side from NORI_WEBHOOK_KEY and is
 * never returned to the client.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { getAuthUser } from '@/lib/get-auth-user'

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

  const key = process.env.NORI_WEBHOOK_KEY?.trim()
  if (!key) {
    return NextResponse.json({ error: 'NORI_WEBHOOK_KEY is not configured on the server' }, { status: 500 })
  }

  let res: Response
  try {
    res = await fetch(NORI_WEBHOOK_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: parsed.data.action }),
      cache: 'no-store',
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return NextResponse.json({ error: `Could not reach Nori webhook: ${msg}` }, { status: 502 })
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const snippet = text.split(key).join('[redacted]').slice(0, 300)
    return NextResponse.json(
      { error: `Nori webhook returned ${res.status}${snippet ? `: ${snippet}` : ''}` },
      { status: 502 },
    )
  }

  return NextResponse.json({ ok: true, message: SUCCESS_MESSAGE })
}
