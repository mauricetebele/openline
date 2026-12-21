/**
 * GET /api/auto-process/status — { enabled, enabledAt }
 *
 * Lightweight flag readable by ANY signed-in fulfillment user so every
 * browser's regular ShipStation auto-refresh timer pauses while Auto Process
 * is ON (the cycle refreshes ShipStation itself). Enforces the midnight
 * America/New_York auto-off, so an open grid sees enabled=false right after
 * midnight and resumes the user's saved auto-refresh. Settings + mutations are
 * admin-only (/api/auto-process/settings).
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { getSettingsEnforcingMidnight } from '@/lib/auto-process/settings'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const s = await getSettingsEnforcingMidnight()
  return NextResponse.json(
    { enabled: s.enabled, enabledAt: s.enabledAt?.toISOString() ?? null },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
