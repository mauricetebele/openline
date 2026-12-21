/**
 * GET /api/cron/auto-process-labels — every 15 minutes (vercel.json).
 *
 * Runs one Auto Process cycle (see lib/auto-process/cycle). Auth matches the
 * other crons (CRON_SECRET bearer). The midnight America/New_York auto-off is
 * enforced first on every invocation — `*\/15 * * * *` fires at exactly 00:00 ET
 * in both EST and EDT, so the switch reliably turns off at midnight.
 *
 * While the master switch is OFF this does nothing (no CronRun row, no API
 * calls) and returns cleanly.
 */
import { NextRequest, NextResponse } from 'next/server'
import { runCron } from '@/lib/cron-run'
import { getSettingsEnforcingMidnight } from '@/lib/auto-process/settings'
import { runAutoProcessCycle } from '@/lib/auto-process/cycle'

export const dynamic = 'force-dynamic'
export const maxDuration = 300 // refresh + 30s wait + rate shop — same budget as label batches

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization')
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const settings = await getSettingsEnforcingMidnight()
    if (!settings.enabled) return NextResponse.json({ ok: true, skipped: 'disabled' })

    const result = await runCron('auto-process-labels', () => runAutoProcessCycle({ origin: req.nextUrl.origin }), {
      summarize: r => !r.ran
        ? `not run (${r.reason})`
        : `${r.status}: presets ${r.summary.presetsApplied}, rate shopped ${r.summary.ordersRateShopped}, batched ${r.summary.ordersBatched}, skipped ${r.summary.skipped}${r.error ? ` — ${r.error}` : ''}`,
    })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'cron failed' }, { status: 500 })
  }
}
