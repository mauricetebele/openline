/**
 * GET /api/cron/disable-nori
 *
 * Safety net: turn the NORI auto-refresh OFF every day at 6:00 PM Eastern, in
 * case someone forgets to disable it. Scheduled at 22:00 AND 23:00 UTC
 * (vercel.json); this handler acts only when it is actually the 18:00 hour in
 * America/New_York, so it fires exactly once a day at 6 PM ET year-round
 * (DST-correct). The disable is idempotent and leaves the interval untouched.
 */
import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { cronGet } from '@/lib/cron-handler'

export const dynamic = 'force-dynamic'

const SINGLETON_ID = 'singleton'

function easternHour(): number {
  // Hour (0-23) right now in America/New_York — handles EST/EDT automatically.
  const s = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    hour12: false,
  }).format(new Date())
  // Intl can emit "24" for midnight in some runtimes — normalize to 0.
  const h = parseInt(s, 10)
  return h === 24 ? 0 : h
}

export const GET = cronGet('disable-nori', async (_req: NextRequest) => {
  if (easternHour() !== 18) {
    return { skipped: 'not-6pm-et' }
  }
  const settings = await prisma.storeSettings.findUnique({ where: { id: SINGLETON_ID } })
  if (!settings?.noriAutoRefreshEnabled) {
    return { alreadyOff: true }
  }
  await prisma.storeSettings.update({
    where: { id: SINGLETON_ID },
    data: { noriAutoRefreshEnabled: false },
  })
  return { disabled: true }
})
