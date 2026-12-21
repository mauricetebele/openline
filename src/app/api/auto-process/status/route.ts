/**
 * GET /api/auto-process/status — { enabled, enabledAt, activity }
 *
 * Lightweight flag readable by ANY signed-in fulfillment user so every
 * browser's regular ShipStation auto-refresh timer pauses while Auto Process
 * is ON (the cycle refreshes ShipStation itself). Enforces the midnight
 * America/New_York auto-off, so an open grid sees enabled=false right after
 * midnight and resumes the user's saved auto-refresh. Settings + mutations are
 * admin-only (/api/auto-process/settings).
 *
 * `activity` is the robot's live status (see lib/auto-process/activity): the
 * running cycle's current phase, "Buying labels" while its label batch is
 * still PENDING/RUNNING, or an idle state (off / waiting for the next
 * 15-minute cycle / last cycle failed, stopped or crashed). Read-only.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { getSettingsEnforcingMidnight } from '@/lib/auto-process/settings'
import { loadAutoProcessActivity } from '@/lib/auto-process/activity-server'
import type { AutoProcessActivity } from '@/lib/auto-process/activity'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const s = await getSettingsEnforcingMidnight()
  let activity: AutoProcessActivity | null = null
  try {
    activity = await loadAutoProcessActivity(s)
  } catch (e) {
    // Never let the activity readout break the enabled flag the grids rely on.
    console.error('[AutoProcess] status: activity unavailable:', e)
  }
  return NextResponse.json(
    { enabled: s.enabled, enabledAt: s.enabledAt?.toISOString() ?? null, activity },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
