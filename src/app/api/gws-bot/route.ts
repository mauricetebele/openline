/**
 * GET /api/gws-bot — GWS Bot control panel state:
 *   { enabled, updatedAt, updatedBy, products, logs }   (latest 50 logs, newest first)
 * `enabled` defaults to true when the gws_bot_config row doesn't exist yet.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { getGwsBotConfig, listGwsBotLogs, listGwsBotProducts } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const [config, products, logs] = await Promise.all([getGwsBotConfig(), listGwsBotProducts(), listGwsBotLogs(50)])
    return NextResponse.json({ ...config, products, logs })
  } catch (err) {
    console.error('[gws-bot] GET failed', err)
    return NextResponse.json({ error: 'Failed to load GWS Bot state' }, { status: 500 })
  }
}
