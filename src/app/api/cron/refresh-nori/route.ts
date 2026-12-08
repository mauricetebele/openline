/**
 * GET /api/cron/refresh-nori
 *
 * Base cadence: every minute (vercel.json). This handler only fires the
 * "ShipStation Refresh" NORI action when auto-refresh is ENABLED and the
 * configured interval has elapsed since the last run — so the effective
 * cadence is the user's "every X minutes" (set on /nori).
 *
 * Does NOT use cronGet(): no-op ticks (disabled / not-due) must not record a
 * CronRun. Only an actual fire is wrapped in runCron() so it shows on the
 * Cron Status panel and in /nori "Recent requests".
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { runCron } from '@/lib/cron-run'
import { sendNoriAction } from '@/lib/nori'

export const dynamic = 'force-dynamic'

const SINGLETON_ID = 'singleton'
const DUE_SLACK_MS = 30_000 // fire slightly early to avoid a systematic +1-min drift

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization')
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const settings = await prisma.storeSettings.findUnique({ where: { id: SINGLETON_ID } })
  if (!settings?.noriAutoRefreshEnabled) {
    return NextResponse.json({ skipped: 'disabled' })
  }

  const intervalMs = Math.max(1, settings.noriAutoRefreshIntervalMin) * 60_000
  const last = settings.noriAutoRefreshLastRunAt?.getTime() ?? 0
  const elapsed = Date.now() - last
  if (last > 0 && elapsed < intervalMs - DUE_SLACK_MS) {
    return NextResponse.json({ skipped: 'not-due', nextInMs: intervalMs - elapsed })
  }

  // Claim this tick BEFORE firing so an overlapping invocation can't double-send.
  await prisma.storeSettings.update({
    where: { id: SINGLETON_ID },
    data: { noriAutoRefreshLastRunAt: new Date() },
  })

  try {
    const result = await runCron('refresh-nori', async () => sendNoriAction('shipstation_refresh'))
    if (!result.ok) {
      return NextResponse.json({ ran: true, ok: false, error: result.error }, { status: result.httpStatus })
    }
    return NextResponse.json({ ran: true, ok: true, requestId: result.request?.id })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'cron failed' }, { status: 500 })
  }
}
