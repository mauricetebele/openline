/**
 * GET /api/cron/sync-fba-orders — Vercel Cron (every 15 minutes, :07/:22/:37/:52)
 *
 * Incremental FBA (AFN) order sync via the Reports API. Each invocation does a
 * few small, bounded steps per (account, stream) cursor and persists progress
 * (see src/lib/amazon/afn-report-sync.ts). The backfill from 2026-12-02 is done
 * by this same cron: it walks 7-day report windows until it catches up.
 *
 * Any stream failure fails the cron run (cron_runs = FAILED) after all other
 * cursors have had their turn, so one broken stream never blocks the others.
 */
import { prisma } from '@/lib/prisma'
import { cronGet } from '@/lib/cron-handler'
import { runAfnReportSync } from '@/lib/amazon/afn-report-sync'
import { createPrismaAfnStore, createSpApiReportsApi } from '@/lib/amazon/afn-report-store'

export const maxDuration = 300

/** Stop starting new steps ~70s before Vercel's 300s kill (the longest step needs ≤60s). */
const WORK_BUDGET_MS = 230_000

export const GET = cronGet('sync-fba-orders', async (_req, run) => {
  const startedAt = Date.now()
  const deadlineMs = startedAt + WORK_BUDGET_MS

  // Legacy GetOrders-based FBA jobs (trigger 'cron-fba') are no longer created.
  // Close any left RUNNING/PENDING by the old code so they can't block or
  // confuse the MFN sync's "already running" checks.
  await prisma.orderSyncJob.updateMany({
    where: { trigger: 'cron-fba', status: { in: ['PENDING', 'RUNNING'] } },
    data: { status: 'FAILED', errorMessage: 'Superseded: FBA orders now sync via the Reports API cursor', completedAt: new Date() },
  })

  const result = await runAfnReportSync({
    store: createPrismaAfnStore(),
    apiFor: account => createSpApiReportsApi(account.id, deadlineMs),
    now: () => Date.now(),
    deadlineMs,
  })

  await run.setDetail(result.cursors
    .map(c => `${c.stream}@${c.sellerId}: ${c.phase} thru ${c.dataCurrentThrough}${c.totalGroups ? ` (${c.rowOffset}/${c.totalGroups})` : ''}`)
    .join(' | ')
    .slice(0, 500))

  if (result.failures.length > 0) {
    // Throwing marks the cron run FAILED; the per-cursor detail is in the message.
    throw new Error(`FBA sync: ${result.failures.length} stream(s) failed — ` +
      result.failures.map(f => `${f.stream}@${f.accountId}: ${f.error}`).join(' || '))
  }
  return result
}, { maxDurationSec: maxDuration })
