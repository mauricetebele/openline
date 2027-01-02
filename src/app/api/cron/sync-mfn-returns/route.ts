/**
 * POST /api/cron/sync-mfn-returns
 * Triggered daily at 6 AM UTC by Vercel cron.
 * 1. Syncs last 2 days of MFN returns for all active accounts
 * 2. Auto-runs SICKW iCloud checks on new Apple returns with serials
 * 3. Refreshes tracking status for all in-system returns from the last 30 days
 */
export const maxDuration = 300

import { prisma } from '@/lib/prisma'
import { syncMfnReturns, autoCheckNewReturns } from '@/lib/amazon/mfn-returns'
import { getCarrierStatus } from '@/lib/ups-tracking'
import { cronGet } from '@/lib/cron-handler'

export const GET = cronGet('sync-mfn-returns', async () => {
  const accounts = await prisma.amazonAccount.findMany({ where: { isActive: true } })
  if (accounts.length === 0) {
    return { message: 'No active accounts' }
  }

  const end = new Date(Date.now() - 5 * 60 * 1000) // 5-min buffer
  // 45-day window: re-pulls in-flight returns so their status (e.g. a "needs
  // label" return that later completes/refunds) keeps refreshing, instead of
  // freezing at the status captured when the return first fell in a 2-day window.
  const start = new Date(end.getTime() - 45 * 24 * 60 * 60 * 1000)

  const results: { accountId: string; step: string; status: string; message?: string }[] = []

  for (const account of accounts) {
    // Step 1: Sync MFN returns
    const job = await prisma.mFNReturnSyncJob.create({
      data: { accountId: account.id, startDate: start, endDate: end, status: 'IN_PROGRESS' },
    })

    try {
      const result = await syncMfnReturns(account.id, job.id, start, end)
      results.push({
        accountId: account.id,
        step: 'sync',
        status: 'ok',
        message: `${result.totalUpserted} returns upserted`,
      })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      await prisma.mFNReturnSyncJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      })
      results.push({ accountId: account.id, step: 'sync', status: 'error', message })
      continue // skip remaining steps if sync failed
    }

    // Step 2: Auto-check new returns via SICKW
    try {
      const checkResult = await autoCheckNewReturns(account.id)
      results.push({
        accountId: account.id,
        step: 'sickw',
        status: 'ok',
        message: `${checkResult.checked} checked, ${checkResult.alertsCreated} alerts`,
      })
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      results.push({ accountId: account.id, step: 'sickw', status: 'error', message })
    }
  }

  // Step 3: Refresh tracking for in-system returns from the last 30 days with tracking numbers
  let trackingRefreshed = 0
  let trackingFailed = 0
  try {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

    // Get all known internal order IDs (non-cancelled)
    const knownOrders = await prisma.$queryRaw<{ amazonOrderId: string }[]>`
      SELECT DISTINCT "amazonOrderId" FROM "orders"
      WHERE "amazonOrderId" IS NOT NULL
        AND "orderStatus" != 'Canceled'
        AND "workflowStatus" != 'CANCELLED'
    `
    const knownOrderIds = new Set(knownOrders.map(o => o.amazonOrderId))

    // Fetch not-yet-delivered returns with tracking that are still "active".
    // Active is keyed off SHIPMENT recency, not when the RMA record was imported:
    // buyers often ship weeks after an RMA is created, so a package can be in
    // transit while its record is already >30 days old. Refresh anything whose
    // record was imported, tendered to the carrier, or estimated to deliver
    // within the last 30 days — that keeps a live package refreshing until it's
    // delivered or its shipment genuinely goes stale.
    const trackable = await prisma.mFNReturn.findMany({
      where: {
        trackingNumber: { not: null },
        AND: [
          {
            // `not: { contains }` excludes NULL rows in Postgres/Prisma, so
            // brand-new returns (carrierStatus still null) would never get their
            // first refresh. Explicitly include nulls.
            OR: [
              { carrierStatus: null },
              { carrierStatus: { not: { contains: 'delivered' } } },
            ],
          },
          {
            OR: [
              { importedAt: { gte: thirtyDaysAgo } },
              { tenderedAt: { gte: thirtyDaysAgo } },
              { estimatedDelivery: { gte: thirtyDaysAgo } },
            ],
          },
        ],
      },
      select: { id: true, orderId: true, trackingNumber: true },
    })

    // Filter to in-system only
    const inSystem = trackable.filter(r => knownOrderIds.has(r.orderId))

    for (const ret of inSystem) {
      try {
        const result = await getCarrierStatus(ret.trackingNumber!)
        await prisma.mFNReturn.update({
          where: { id: ret.id },
          data: {
            carrierStatus: result.status,
            deliveredAt: result.deliveredAt,
            estimatedDelivery: result.estimatedDelivery,
            trackingUpdatedAt: new Date(),
            // Only set once known; never clobber a captured tender date with null
            ...(result.shippedAt ? { tenderedAt: result.shippedAt } : {}),
          },
        })
        trackingRefreshed++
      } catch {
        trackingFailed++
      }
    }

    results.push({
      accountId: 'all',
      step: 'tracking',
      status: 'ok',
      message: `${trackingRefreshed} refreshed, ${trackingFailed} failed (of ${inSystem.length} in-system)`,
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    results.push({ accountId: 'all', step: 'tracking', status: 'error', message })
  }

  console.log('[Cron] sync-mfn-returns complete:', results)
  return { ok: true, results }
})
