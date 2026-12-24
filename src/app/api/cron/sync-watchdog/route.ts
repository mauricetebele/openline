/**
 * GET /api/cron/sync-watchdog — Vercel Cron (every 30 min, :13/:43)
 *
 * Emails SYNC_ALERT_EMAIL (default maurice@openline.us) when FBA sync data is
 * more than 6h stale or a stream has ≥3 consecutive failures (either stream).
 * Also closes out cron_runs left RUNNING by killed functions.
 * See src/lib/amazon/afn-sync-watchdog.ts for the rules.
 */
import { prisma } from '@/lib/prisma'
import { cronGet } from '@/lib/cron-handler'
import { sweepStaleCronRuns } from '@/lib/cron-run'
import { resend } from '@/lib/resend'
import { loadLastWatchdogAlert, runSyncWatchdog } from '@/lib/amazon/afn-sync-watchdog'

export const maxDuration = 60

const FROM = 'Open Line Mobility <maurice@openline.us>'

export const GET = cronGet('sync-watchdog', async () => {
  const swept = await sweepStaleCronRuns().catch(() => 0)
  const result = await runSyncWatchdog({
    loadAccounts: () => prisma.amazonAccount.findMany({ where: { isActive: true }, select: { id: true, sellerId: true } }),
    loadCursors: ids => prisma.amazonSyncCursor.findMany({ where: { accountId: { in: ids } } }),
    loadLastAlert: () => loadLastWatchdogAlert(prisma, Date.now()),
    sendEmail: async ({ subject, html }) => {
      const to = process.env.SYNC_ALERT_EMAIL || 'maurice@openline.us'
      // Resend reports failures in the return value, it does not throw.
      const { error } = await resend.emails.send({ from: FROM, to, subject, html })
      if (error) throw new Error(`Resend failed to send the sync alert: ${error.message ?? JSON.stringify(error)}`)
    },
    now: () => Date.now(),
  })
  return { ...result, sweptCronRuns: swept }
}, { maxDurationSec: maxDuration })
