/**
 * GET /api/gws-bot/logs?limit=50 — recent GWS Bot run logs, newest first (max 500).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { listGwsBotLogs, parseLogLimit } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const logs = await listGwsBotLogs(parseLogLimit(req.nextUrl.searchParams.get('limit')))
    return NextResponse.json({ logs })
  } catch (err) {
    console.error('[gws-bot] logs GET failed', err)
    return NextResponse.json({ error: 'Failed to load run logs' }, { status: 500 })
  }
}
