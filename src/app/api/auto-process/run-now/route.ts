/**
 * POST /api/auto-process/run-now — ADMIN
 *
 * Triggers one Auto Process cycle immediately instead of waiting for the next
 * 15-minute cron slot (the "Auto Process Now" button on the monitor). The cycle
 * runs in the background (kept alive by waitUntil) and writes its live activity +
 * an AutoProcessRun history record exactly like a scheduled run, so the monitor's
 * countdown flips to the working state and then resets to the next cycle.
 *
 * Concurrency-safe: runAutoProcessCycle acquires the same single run lock as the
 * cron, so a manual trigger during an in-flight cycle is a no-op ('locked').
 */
import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { getSettingsEnforcingMidnight } from '@/lib/auto-process/settings'
import { runAutoProcessCycle } from '@/lib/auto-process/cycle'

export const dynamic = 'force-dynamic'
export const maxDuration = 300 // same budget as a scheduled cycle

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  const settings = await getSettingsEnforcingMidnight()
  if (!settings.enabled) {
    return NextResponse.json({ error: 'Turn Auto Process on first.' }, { status: 400 })
  }

  // Fire-and-forget: start the cycle now and let it run to completion in the
  // background. The monitor polls /status and will show it working within seconds.
  waitUntil(
    runAutoProcessCycle({ origin: req.nextUrl.origin })
      .catch(err => console.error('[auto-process/run-now] cycle error:', err)),
  )

  return NextResponse.json({ ok: true, started: true })
}
