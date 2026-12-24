/**
 * GET /api/cron/sync-orders — Vercel Cron (every 10 min)
 * Syncs unshipped MFN orders for all active Amazon accounts, then BackMarket.
 *
 * FBA orders sync in /api/cron/sync-fba-orders; ShipStation enrichment runs in
 * its own cron (/api/cron/enrich-shipstation) so it can't push this function
 * past the 300s limit. Any account/BackMarket failure fails the cron run.
 */
import { prisma } from '@/lib/prisma'
import { syncUnshippedOrders } from '@/lib/amazon/sync-orders'
import { syncBackMarketOrders } from '@/lib/backmarket/sync-orders'
import { cronGet } from '@/lib/cron-handler'

export const maxDuration = 300

const STALE_MINUTES = 10

export const GET = cronGet('sync-orders', async () => {
  // Clean up stale jobs (PENDING/RUNNING > 10 min old). Legacy FBA jobs
  // ('cron-fba') are owned by the FBA cron and are not touched here.
  const staleThreshold = new Date(Date.now() - STALE_MINUTES * 60 * 1000)
  await prisma.orderSyncJob.updateMany({
    where: {
      status: { in: ['PENDING', 'RUNNING'] },
      startedAt: { lt: staleThreshold },
      trigger: { not: 'cron-fba' },
    },
    data: { status: 'FAILED', errorMessage: 'Stale job cleaned up by cron', completedAt: new Date() },
  })

  // Fetch all active accounts
  const accounts = await prisma.amazonAccount.findMany({
    where: { isActive: true },
    select: { id: true, sellerId: true },
  })

  const results: { accountId: string; sellerId: string; jobId?: string; skipped?: boolean; error?: string }[] = []

  // Sync each account sequentially to avoid rate-limit issues
  for (const account of accounts) {
    // Skip if there's already a recent in-progress sync (prevents cron/manual overlap).
    // FBA jobs don't conflict with the MFN sync, so they don't block it.
    const activeJob = await prisma.orderSyncJob.findFirst({
      where: { accountId: account.id, status: { in: ['PENDING', 'RUNNING'] }, trigger: { not: 'cron-fba' } },
    })
    if (activeJob) {
      results.push({ accountId: account.id, sellerId: account.sellerId, skipped: true })
      continue
    }

    try {
      // Force a full (non-incremental) sync roughly once a day so the
      // stale-PENDING cleanup runs and prunes orders cancelled on Amazon.
      // Incremental syncs never re-fetch those, so they'd otherwise linger
      // PENDING forever and suppress pushed qty (lost sales).
      const lastFull = await prisma.orderSyncJob.findFirst({
        where: { accountId: account.id, status: 'COMPLETED', trigger: 'cron-full' },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      })
      const forceFull =
        !lastFull?.completedAt ||
        Date.now() - lastFull.completedAt.getTime() > 20 * 60 * 60 * 1000

      const job = await prisma.orderSyncJob.create({
        data: { accountId: account.id, status: 'PENDING', trigger: forceFull ? 'cron-full' : 'cron' },
      })
      await syncUnshippedOrders(account.id, job.id, 'mfn-only', forceFull)
      results.push({ accountId: account.id, sellerId: account.sellerId, jobId: job.id })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[cron/sync-orders] Error syncing account ${account.sellerId}:`, message)
      results.push({ accountId: account.id, sellerId: account.sellerId, error: message })
    }
  }

  // ── BackMarket sync ──────────────────────────────────────────────────────
  let bmResult: { jobId?: string; skipped?: boolean; error?: string } | undefined
  const bmCredential = await prisma.backMarketCredential.findFirst({
    where: { isActive: true },
    select: { id: true },
  })
  if (bmCredential && accounts.length > 0) {
    const bmAccountId = accounts[0].id // reuse first active Amazon account
    try {
      const bmJob = await prisma.orderSyncJob.create({
        data: { accountId: bmAccountId, status: 'PENDING', source: 'backmarket', trigger: 'cron' },
      })
      await syncBackMarketOrders(bmAccountId, bmJob.id)
      bmResult = { jobId: bmJob.id }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[cron/sync-orders] BackMarket sync error:', message)
      bmResult = { error: message }
    }
  }

  const result = { synced: results.length, results, backmarket: bmResult ?? null }
  const failed = results.filter(r => r.error)
  if (failed.length > 0 || bmResult?.error) {
    // Fail the cron run (cron_runs = FAILED) instead of reporting COMPLETED.
    const parts = failed.map(r => `${r.sellerId}: ${r.error}`)
    if (bmResult?.error) parts.push(`BackMarket: ${bmResult.error}`)
    throw new Error(`Order sync failed — ${parts.join(' || ')}`)
  }
  return result
}, { maxDurationSec: maxDuration })
