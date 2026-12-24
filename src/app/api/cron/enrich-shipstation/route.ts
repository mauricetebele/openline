/**
 * GET /api/cron/enrich-shipstation — Vercel Cron (every 10 min, offset to :05/:15/…)
 *
 * Fills ssOrderId / ship-to address on MFN orders from ShipStation. Split out
 * of /api/cron/sync-orders, where its unbounded loops pushed every run past
 * the 300s limit. Bounded here by a shared deadline (every list call and lookup
 * checks it), a per-run lookup cap, and rotation so the long tail of orders
 * that never match in ShipStation can't starve the rest.
 *
 * The manual "enrich" button (/api/orders/enrich-shipstation) is a separate,
 * user-initiated streaming route and is unchanged.
 */
import { prisma } from '@/lib/prisma'
import { cronGet } from '@/lib/cron-handler'
import { enrichOrdersFromShipStation, type EnrichResult } from '@/lib/shipstation/enrich-orders'

export const maxDuration = 300

const WORK_BUDGET_MS = 240_000
const LOOKUPS_PER_ACCOUNT = 40

export const GET = cronGet('enrich-shipstation', async () => {
  const deadlineMs = Date.now() + WORK_BUDGET_MS
  const accounts = await prisma.amazonAccount.findMany({
    where: { isActive: true },
    select: { id: true, sellerId: true },
    orderBy: { createdAt: 'asc' },
  })
  const results: ({ sellerId: string } & (EnrichResult | { error: string }))[] = []
  for (const account of accounts) {
    if (Date.now() > deadlineMs - 15_000) { results.push({ sellerId: account.sellerId, error: 'skipped: time budget used' }); continue }
    try {
      const r = await enrichOrdersFromShipStation(account.id, {
        deadlineMs,
        maxLookups: LOOKUPS_PER_ACCOUNT,
        onProgress: msg => console.log(msg),
      })
      results.push({ sellerId: account.sellerId, ...r })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error('[cron/enrich-shipstation] error:', message)
      results.push({ sellerId: account.sellerId, error: message })
    }
  }
  const errors = results.filter((r): r is { sellerId: string; error: string } => 'error' in r && !r.error.startsWith('skipped'))
  if (errors.length > 0) throw new Error(`ShipStation enrichment failed — ${errors.map(e => `${e.sellerId}: ${e.error}`).join(' || ')}`)
  return { results }
}, { maxDurationSec: maxDuration })
