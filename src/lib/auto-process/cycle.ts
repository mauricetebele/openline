/**
 * Auto Process cycle — run every 15 minutes by /api/cron/auto-process-labels
 * while the master switch is ON.
 *
 *   1. Apply default package presets (same resolution as POST
 *      /api/orders/apply-default-package-presets) to eligible orders that have
 *      NO applied preset yet — a manual choice is never overwritten.
 *   2. Refresh ShipStation (same as POST /api/shipstation/refresh). A failure
 *      stops the cycle here (recorded in the last run; no orders flagged).
 *   3. Wait 30 seconds.
 *   4. Rate shop eligible orders whose applied preset is enabled for Auto
 *      Process (same logic as POST /api/orders/rate-shop-applied-presets).
 *      Orders whose preset was applied by hand (not by step 1) are never
 *      auto-labeled — they are flagged SKIPPED for manual processing.
 *   5. Start ONE label batch (same flow as the Label Batch button) for eligible
 *      orders whose saved winning rate is an allowed shipping method for the
 *      preset AND ≤ the preset's max rate. Immediately before creating it, the
 *      master switch + midnight ET cutoff are re-checked; if off, abort.
 *
 * Eligibility (re-checked at every step and inside the batch transaction):
 * Unshipped tab (PROCESSING, orderStatus ≠ Pending, channel ≠ AFN or null),
 * Amazon (orderSource=amazon, not ACC-), Ship By Today (latestShipDate < start
 * of tomorrow America/Los_Angeles — same as the grid's dueToday=1 filter), no
 * label, not in a PENDING/RUNNING label batch, not already AUTO_PROCESSED, and
 * total quantity === 1.
 *
 * Every order in the candidate set (all of the above except the qty rule) that
 * is evaluated but not auto-labeled is flagged SKIPPED with a specific reason.
 */
import { Prisma } from '@prisma/client'
import { waitUntil } from '@vercel/functions'
import { prisma } from '@/lib/prisma'
import { pacificStartOfTomorrow } from '@/lib/ship-by-today'
import { loadSkuToDefaultPresetProduct, resolveDefaultPackagePreset } from '@/lib/default-package-presets'
import { refreshAllShipStationStores } from '@/lib/shipstation/store-refresh'
import { prepareAppliedPresetRateShop, rateShopAppliedPresetOrders } from '@/lib/rate-shop-applied-presets'
import { createLabelBatchForOrders } from '@/lib/label-batch'
import { clampShipDate } from '@/lib/ship-date'
import { isPastMidnightCutoff } from './ny-time'
import {
  SETTINGS_ID, acquireAutoProcessLock, getSettingsEnforcingMidnight,
  releaseAutoProcessLock, touchAutoProcessLock,
} from './settings'

export const AUTO_PROCESSED = 'AUTO_PROCESSED'
export const SKIPPED = 'SKIPPED'

/** Wait after the ShipStation refresh finishes before rate shopping. */
export const POST_REFRESH_WAIT_MS = 30_000

/** Max individual skipped orders kept in the last-run summary (counts are exact). */
const MAX_SKIPPED_DETAILS = 200

export type SkipCategory =
  | 'multi_unit'
  | 'no_default_preset'
  | 'preset_not_enabled'
  | 'manual_preset'
  | 'rate_shop_failed'
  | 'method_not_allowed'
  | 'over_max_rate'
  | 'not_batchable'

export const SKIP_CATEGORY_LABELS: Record<SkipCategory, string> = {
  multi_unit:         'More than one unit',
  no_default_preset:  'No default package preset',
  preset_not_enabled: 'Package preset not enabled for auto process',
  manual_preset:      'Package preset applied by hand',
  rate_shop_failed:   'Rate shop failed',
  method_not_allowed: 'Shipping method not allowed',
  over_max_rate:      'Over max rate',
  not_batchable:      'Not batchable',
}

export interface AutoProcessRunSummary {
  candidates:        number
  presetsApplied:    number
  ordersRateShopped: number
  rateShopFailures:  number
  ordersBatched:     number
  batchId:           string | null
  skipped:           number
  skipReasons:       Partial<Record<SkipCategory, number>>
  skippedOrders:     { orderId: string; amazonOrderId: string; olmNumber: number | null; category: SkipCategory; reason: string }[]
  refreshMessage?:   string | null
}

export type AutoProcessCycleResult =
  | { ran: false; reason: 'disabled' | 'locked' }
  | { ran: true; status: 'COMPLETED' | 'FAILED' | 'ABORTED'; error: string | null; summary: AutoProcessRunSummary }

/** Cycle stopped on purpose (switch turned off / midnight cutoff / lock lost). */
class CycleAbort extends Error {}
/** Cycle failed (e.g. ShipStation refresh error) — recorded as FAILED. */
class CycleFailure extends Error {}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * Candidate set: Amazon orders on the Unshipped tab that are Ship By Today,
 * have no label, aren't in an active label batch and aren't AUTO_PROCESSED.
 * (Quantity is checked separately so multi-unit orders can be flagged.)
 */
export function autoProcessCandidateWhere(now: Date = new Date()): Prisma.OrderWhereInput {
  return {
    // Fulfillment grid Unshipped tab
    workflowStatus: 'PROCESSING',
    orderStatus:    { not: 'Pending' },
    // Amazon only — never Back Market, wholesale or accessorial (ACC-) orders
    orderSource:    'amazon',
    NOT:            { amazonOrderId: { startsWith: 'ACC-' } },
    // Ship By Today — identical to GET /api/orders?dueToday=1 (Amazon branch)
    latestShipDate: { lt: pacificStartOfTomorrow(now) },
    // Not already labeled / in an active batch
    label:           { is: null },
    labelUploads:    { none: {} },
    labelBatchItems: { none: { batch: { status: { in: ['PENDING', 'RUNNING'] } } } },
    AND: [
      { OR: [{ fulfillmentChannel: { not: 'AFN' } }, { fulfillmentChannel: null }] },
      { OR: [{ autoProcessStatus: null }, { autoProcessStatus: { not: AUTO_PROCESSED } }] },
    ],
  }
}

const candidateInclude = {
  items: true,
  appliedPackagePreset: true,
} satisfies Prisma.OrderInclude

type CandidateOrder = Prisma.OrderGetPayload<{ include: typeof candidateInclude }>

function loadCandidates(): Promise<CandidateOrder[]> {
  return prisma.order.findMany({
    where:   autoProcessCandidateWhere(),
    include: candidateInclude,
    orderBy: { latestShipDate: 'asc' },
  })
}

const totalQty = (o: { items: { quantityOrdered: number }[] }) =>
  o.items.reduce((s, i) => s + i.quantityOrdered, 0)

const money = (n: number) => `$${n.toFixed(2)}`

const normService = (s: string) => s.trim().toLowerCase()

/** The applied preset was chosen by a person (not by Auto Process step 1). */
const presetAppliedByHand = (o: CandidateOrder) =>
  o.appliedPackagePresetId != null && o.appliedPackagePresetId !== o.autoProcessAppliedPresetId

interface Skip { category: SkipCategory; reason: string }

/**
 * Prefix a skip reason with the "applied by hand" note so staff know the
 * order kept its manual preset (Auto Process never overwrites it).
 */
function withManualNote(o: CandidateOrder, skip: Skip): Skip {
  if (!presetAppliedByHand(o)) return skip
  return {
    category: skip.category,
    reason: `A package preset was already applied by hand ("${o.appliedPackagePreset?.name ?? 'unknown'}") — ${skip.reason}`,
  }
}

async function loadPresetConfigs() {
  const rows = await prisma.autoProcessPresetConfig.findMany()
  return new Map(rows.map(r => [r.packagePresetId, r]))
}

/** Re-read the switch (with midnight ET cutoff) and confirm we still hold the lock. */
async function assertStillOn(token: string, stage: string): Promise<void> {
  const s = await getSettingsEnforcingMidnight()
  if (!s.enabled) {
    throw new CycleAbort(`Auto Process was turned off (manually or by the midnight ET cutoff) ${stage} — cycle stopped, no label batch created.`)
  }
  if (!(await touchAutoProcessLock(token))) {
    throw new CycleAbort(`Run lock was lost ${stage} — cycle stopped, no label batch created.`)
  }
}

/**
 * Hand the new batch to a fresh invocation of the existing /continue endpoint
 * (full time budget, same runLabelBatch processor). If that call can't be made,
 * the every-minute resume-label-batches cron starts the PENDING batch anyway.
 */
function kickOffLabelBatch(batchId: string, origin: string | null): void {
  const base = process.env.NEXT_PUBLIC_APP_URL || origin
  if (!base) return
  const url = new URL('/api/orders/label-batch/continue', base).toString()
  waitUntil(
    fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'x-batch-secret': process.env.BATCH_CHAIN_SECRET || 'internal' },
      body:    JSON.stringify({ batchId }),
    })
      .then(r => { if (!r.ok) console.warn('[AutoProcess] batch=%s kickoff HTTP %d — resume cron will start it', batchId, r.status) })
      .catch(err => console.warn('[AutoProcess] batch=%s kickoff failed — resume cron will start it:', batchId, err)),
  )
}

export async function runAutoProcessCycle(opts: { origin?: string | null } = {}): Promise<AutoProcessCycleResult> {
  // Midnight America/New_York cutoff is enforced first, on every invocation.
  const settings = await getSettingsEnforcingMidnight()
  if (!settings.enabled) return { ran: false, reason: 'disabled' }

  const token = await acquireAutoProcessLock()
  if (!token) {
    // Either another cycle holds a live lock, or the switch flipped off.
    const again = await getSettingsEnforcingMidnight()
    return { ran: false, reason: again.enabled ? 'locked' : 'disabled' }
  }

  const startedAt = new Date()
  await prisma.autoProcessSettings.update({
    where: { id: SETTINGS_ID },
    data:  { lastRunStartedAt: startedAt, lastRunFinishedAt: null, lastRunStatus: 'RUNNING', lastRunError: null },
  })

  const summary: AutoProcessRunSummary = {
    candidates: 0, presetsApplied: 0, ordersRateShopped: 0, rateShopFailures: 0,
    ordersBatched: 0, batchId: null, skipped: 0, skipReasons: {}, skippedOrders: [],
  }
  let status: 'COMPLETED' | 'FAILED' | 'ABORTED' = 'COMPLETED'
  let error: string | null = null

  try {
    // ── Step 1: apply default package presets (never overwrite a manual one) ──
    const step1 = await loadCandidates()
    summary.candidates = step1.length
    // Why a preset couldn't be resolved — reused as the skip reason in step 4.
    const noPresetReasons = new Map<string, string>()

    const needsPreset = step1.filter(o => totalQty(o) === 1 && !o.appliedPackagePresetId)
    const skuToProduct = await loadSkuToDefaultPresetProduct(
      needsPreset.flatMap(o => o.items.map(i => i.sellerSku).filter((s): s is string => s != null)),
    )
    for (const o of needsPreset) {
      const resolved = resolveDefaultPackagePreset(o, skuToProduct)
      if (!resolved.ok) {
        const detail =
          resolved.reason === 'sku_unmapped' ? ` (SKU "${o.items[0]?.sellerSku}" is not mapped to a product)`
          : resolved.reason === 'no_sku' ? ' (no seller SKU on the order item)'
          : ''
        noPresetReasons.set(o.id, `No default package preset${detail}`)
        continue
      }
      // Conditional on "still no preset + still eligible" so a preset a person
      // applies mid-cycle is never overwritten.
      const res = await prisma.order.updateMany({
        where: { id: o.id, appliedPackagePresetId: null, ...autoProcessCandidateWhere() },
        data:  { appliedPackagePresetId: resolved.preset.id, autoProcessAppliedPresetId: resolved.preset.id },
      })
      summary.presetsApplied += res.count
    }

    // ── Step 2: ShipStation refresh (same as the Refresh ShipStation button) ──
    await assertStillOn(token, 'before the ShipStation refresh')
    const refresh = await refreshAllShipStationStores()
    if (!refresh.ok) throw new CycleFailure(refresh.error.replace(/^ShipStation refresh failed:\s*/i, ''))
    summary.refreshMessage = refresh.statusError
      ? `${refresh.message} (could not read store statuses: ${refresh.statusError})`
      : refresh.message

    // ── Step 3: wait 30 seconds after the refresh finishes ───────────────────
    await touchAutoProcessLock(token)
    await sleep(POST_REFRESH_WAIT_MS)
    await assertStillOn(token, 'after the ShipStation refresh wait')

    // ── Step 4: rate shop orders whose preset is enabled for Auto Process ────
    const configs = await loadPresetConfigs()
    const step4 = await loadCandidates()
    const skips = new Map<string, Skip>()
    const toRateShop: CandidateOrder[] = []

    for (const o of step4) {
      const qty = totalQty(o)
      if (qty !== 1) {
        skips.set(o.id, { category: 'multi_unit', reason: `More than one unit (qty: ${qty})` })
        continue
      }
      const preset = o.appliedPackagePreset
      if (!preset) {
        skips.set(o.id, { category: 'no_default_preset', reason: noPresetReasons.get(o.id) ?? 'No default package preset' })
        continue
      }
      // A preset chosen by a person (not by step 1) is a manual decision —
      // never auto-buy on it; leave the order for manual processing.
      if (presetAppliedByHand(o)) {
        skips.set(o.id, { category: 'manual_preset', reason: `A package preset was already applied by hand ("${preset.name}")` })
        continue
      }
      if (!configs.get(preset.id)?.included) {
        skips.set(o.id, { category: 'preset_not_enabled', reason: `Package preset not enabled for auto process ("${preset.name}")` })
        continue
      }
      toRateShop.push(o)
    }

    // presetId each order was rate-shopped with — a preset changed mid-cycle
    // invalidates the stored rate for auto-labeling.
    const shoppedWith = new Map<string, string>()
    if (toRateShop.length > 0) {
      const prep = await prepareAppliedPresetRateShop(false)
      if (!prep.ok) {
        for (const o of toRateShop) {
          skips.set(o.id, withManualNote(o, { category: 'rate_shop_failed', reason: `Rate shop failed: ${prep.error}` }))
        }
        summary.rateShopFailures = toRateShop.length
      } else {
        summary.ordersRateShopped = toRateShop.length
        await touchAutoProcessLock(token)
        await rateShopAppliedPresetOrders(
          prep.ctx, toRateShop, { shipDate: clampShipDate(), carrierFilter: 'all' },
          ev => {
            const o = toRateShop.find(x => x.id === ev.orderId)
            if (!o) return
            if (ev.error) {
              summary.rateShopFailures++
              skips.set(o.id, withManualNote(o, { category: 'rate_shop_failed', reason: `Rate shop failed: ${ev.error}` }))
            } else if (o.appliedPackagePresetId) {
              shoppedWith.set(o.id, o.appliedPackagePresetId)
            }
          },
        )
      }
    }

    // ── Step 5: pick orders whose saved winning rate qualifies ───────────────
    await assertStillOn(token, 'before selecting orders for the label batch')
    const step5 = await loadCandidates()
    const qualifying: string[] = []

    for (const o of step5) {
      const shoppedPresetId = shoppedWith.get(o.id)
      if (!shoppedPresetId) continue // not rate-shopped OK this cycle — reason (if any) set above
      const preset = o.appliedPackagePreset
      const cfg = preset ? configs.get(preset.id) : undefined
      const qty = totalQty(o)
      const skip = (s: Skip) => skips.set(o.id, withManualNote(o, s))

      if (qty !== 1) { skip({ category: 'multi_unit', reason: `More than one unit (qty: ${qty})` }); continue }
      if (!preset || preset.id !== shoppedPresetId) {
        skip({ category: 'rate_shop_failed', reason: 'Package preset changed during the auto process cycle — rate shop again' })
        continue
      }
      if (!cfg?.included) {
        skip({ category: 'preset_not_enabled', reason: `Package preset not enabled for auto process ("${preset.name}")` })
        continue
      }
      if (o.presetRateError) { skip({ category: 'rate_shop_failed', reason: `Rate shop failed: ${o.presetRateError}` }); continue }

      const amount = o.presetRateAmount != null ? Number(o.presetRateAmount) : null
      const service = o.presetRateService?.trim() || null
      if (amount == null || !Number.isFinite(amount) || !service) {
        skip({ category: 'rate_shop_failed', reason: 'Rate shop failed: no winning rate was saved on the order' })
        continue
      }
      const allowed = cfg.allowedServices.map(normService)
      if (allowed.length === 0) {
        skip({ category: 'method_not_allowed', reason: `Winning rate shipping method (${service}) is not allowed for preset ${preset.name} (no allowed shipping methods configured)` })
        continue
      }
      if (!allowed.includes(normService(service))) {
        skip({ category: 'method_not_allowed', reason: `Winning rate shipping method (${service}) is not allowed for preset ${preset.name}` })
        continue
      }
      const max = cfg.maxRate != null ? Number(cfg.maxRate) : null
      if (max == null || !Number.isFinite(max)) {
        skip({ category: 'over_max_rate', reason: `Lowest rate (${money(amount)}) could not be checked — no max rate configured for preset ${preset.name}` })
        continue
      }
      if (amount > max + 1e-9) {
        skip({ category: 'over_max_rate', reason: `Lowest rate (${money(amount)}) was over the max threshold (${money(max)})` })
        continue
      }
      qualifying.push(o.id)
    }

    // ── Final gate + label batch (atomic) ────────────────────────────────────
    // Re-read the switch and the midnight ET cutoff right before creating the
    // batch. If it was turned off mid-cycle (or the cycle crossed midnight),
    // abort without creating a batch.
    await assertStillOn(token, 'before creating the label batch')

    let batchedIds: string[] = []
    if (qualifying.length > 0) {
      const created = await prisma.$transaction(async tx => {
        const s = await tx.autoProcessSettings.findUnique({ where: { id: SETTINGS_ID } })
        if (!s?.enabled || isPastMidnightCutoff(s.enabledAt) || s.lockToken !== token) {
          throw new CycleAbort('Auto Process was turned off (manually or by the midnight ET cutoff) before creating the label batch — no label batch created.')
        }
        // Eligibility re-check inside the transaction (labels, active batches,
        // Unshipped / ship-by-today, single unit).
        const still = await tx.order.findMany({
          where:  { id: { in: qualifying }, ...autoProcessCandidateWhere() },
          select: { id: true, items: { select: { quantityOrdered: true } } },
        })
        const ids = still.filter(o => totalQty(o) === 1).map(o => o.id)
        if (ids.length === 0) return null
        const batch = await createLabelBatchForOrders(ids, { db: tx })
        if (!batch) return null
        await tx.order.updateMany({
          where: { id: { in: batch.orderIds } },
          data:  { autoProcessStatus: AUTO_PROCESSED, autoProcessedAt: new Date(), autoProcessSkipReason: null },
        })
        return batch
      }, { timeout: 30_000 })

      if (created) {
        batchedIds = created.orderIds
        summary.batchId = created.batchId
        summary.ordersBatched = created.totalOrders
        console.log('[AutoProcess] label batch=%s created for %d orders', created.batchId, created.totalOrders)
        kickOffLabelBatch(created.batchId, opts.origin ?? null)
      }
      const batched = new Set(batchedIds)
      for (const id of qualifying) {
        if (!batched.has(id) && !skips.has(id)) {
          skips.set(id, { category: 'not_batchable', reason: 'Not eligible for the label batch (rate missing or errored when the batch was created)' })
        }
      }
    }

    // ── Flag every evaluated-but-not-labeled candidate as SKIPPED ────────────
    const batched = new Set(batchedIds)
    const byId = new Map(step5.map(o => [o.id, o]))
    for (const [orderId, s] of Array.from(skips)) {
      if (batched.has(orderId)) continue
      const o = byId.get(orderId)
      if (!o) continue // left the candidate set mid-cycle — leave it alone
      // Guarded by the candidate filter so an order that was labeled / batched
      // / moved off Unshipped in the meantime is not flagged.
      const res = await prisma.order.updateMany({
        where: { id: orderId, ...autoProcessCandidateWhere() },
        data:  { autoProcessStatus: SKIPPED, autoProcessSkipReason: s.reason, autoProcessedAt: new Date() },
      })
      if (res.count === 0) continue
      summary.skipped++
      summary.skipReasons[s.category] = (summary.skipReasons[s.category] ?? 0) + 1
      if (summary.skippedOrders.length < MAX_SKIPPED_DETAILS) {
        summary.skippedOrders.push({ orderId, amazonOrderId: o.amazonOrderId, olmNumber: o.olmNumber, category: s.category, reason: s.reason })
      }
    }
  } catch (err) {
    if (err instanceof CycleAbort) {
      status = 'ABORTED'
      error = err.message
    } else {
      status = 'FAILED'
      error = err instanceof CycleFailure
        ? `ShipStation refresh failed — cycle stopped before rate shopping/buying: ${err.message}`
        : err instanceof Error ? err.message : String(err)
      console.error('[AutoProcess] cycle failed:', err)
    }
  } finally {
    await prisma.autoProcessSettings.update({
      where: { id: SETTINGS_ID },
      data: {
        lastRunFinishedAt: new Date(),
        lastRunStatus:     status,
        lastRunError:      error,
        lastRunSummary:    summary as unknown as Prisma.InputJsonValue,
      },
    }).catch(e => console.error('[AutoProcess] failed to save last run:', e))
    await releaseAutoProcessLock(token)
  }

  return { ran: true, status, error, summary }
}
