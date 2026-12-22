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
 *      Orders whose sold item's finished goods avg unit cost is higher than
 *      the sale price (possible price mistake — see ./price-check) are
 *      flagged SKIPPED before rate shopping.
 *   5. Start ONE label batch (same flow as the Label Batch button) for eligible
 *      orders whose saved winning rate is an allowed shipping method for the
 *      preset AND ≤ the preset's max rate, re-checking the price-mistake rule
 *      so no label is bought for one. Immediately before creating it, the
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
  type AutoProcessOrderDecision, type AutoProcessRunSummary, type SkipCategory,
} from './run-types'
import {
  SETTINGS_ID, acquireAutoProcessLock, getSettingsEnforcingMidnight,
  releaseAutoProcessLock, touchAutoProcessLock,
} from './settings'
import { AutoProcessActivityReporter } from './activity-server'
import { loadPriceCheckContext, priceCheckNote, priceCheckOrder, type PriceCheckContext } from './price-check'

export { SKIP_CATEGORY_LABELS } from './run-types'
export type { SkipCategory, AutoProcessRunSummary } from './run-types'

export const AUTO_PROCESSED = 'AUTO_PROCESSED'
export const SKIPPED = 'SKIPPED'

/** Wait after the ShipStation refresh finishes before rate shopping. */
export const POST_REFRESH_WAIT_MS = 30_000

/** Max individual skipped orders kept in the last-run summary (counts are exact). */
const MAX_SKIPPED_DETAILS = 200

export type AutoProcessCycleResult =
  | { ran: false; reason: 'disabled' | 'locked' }
  | { ran: true; status: 'COMPLETED' | 'FAILED' | 'ABORTED'; error: string | null; summary: AutoProcessRunSummary; runId: string | null }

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

const fmtServices = (list: string[]) => (list.length ? list.join(', ') : 'none configured')

/**
 * Load price-check data (SKU mapping + finished goods avg unit cost) for the
 * given single-unit orders. A failed lookup never stops the cycle and never
 * skips an order for price — null means "price check unavailable".
 */
async function loadPriceCheckSafe(orders: CandidateOrder[], stage: string): Promise<{ ctx: PriceCheckContext | null; error: string | null }> {
  const single = orders.filter(o => totalQty(o) === 1)
  if (single.length === 0) return { ctx: null, error: null }
  try {
    return { ctx: await loadPriceCheckContext(single), error: null }
  } catch (e) {
    console.error(`[AutoProcess] ${stage} price check lookup failed — not skipping any order for price:`, e)
    return { ctx: null, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * Per-order decision trail for this cycle ("how it decided"). Recording only —
 * nothing here influences eligibility.
 */
class DecisionLog {
  private byId = new Map<string, AutoProcessOrderDecision>()
  /** Orders whose preset Auto Process applied in step 1 of THIS cycle. */
  readonly appliedThisCycle = new Set<string>()

  get(o: CandidateOrder): AutoProcessOrderDecision {
    let d = this.byId.get(o.id)
    if (!d) {
      d = {
        orderId: o.id, amazonOrderId: o.amazonOrderId, olmNumber: o.olmNumber,
        qty: totalQty(o), presetId: null, presetName: null, presetSource: 'none',
        presetIncluded: null, maxRate: null, allowedServices: null,
        rateShopped: false, rateAmount: null, rateCarrier: null, rateService: null, rateError: null,
        outcome: 'pending', skipCategory: null, skipReason: null, trail: [],
      }
      this.byId.set(o.id, d)
      this.syncPreset(o)
    }
    return d
  }

  find(orderId: string) { return this.byId.get(orderId) }

  note(o: CandidateOrder, line: string) { this.get(o).trail.push(line) }

  /** Refresh preset identity/source from the order as currently loaded. */
  syncPreset(o: CandidateOrder) {
    const d = this.byId.get(o.id)
    if (!d) return
    d.qty = totalQty(o)
    d.presetId = o.appliedPackagePresetId
    d.presetName = o.appliedPackagePreset?.name ?? null
    d.presetSource = !o.appliedPackagePresetId ? 'none'
      : presetAppliedByHand(o) ? 'manual'
      : this.appliedThisCycle.has(o.id) ? 'auto_applied'
      : 'already_present'
  }

  /** Snapshot the preset's Auto Process rules as they were at decision time. */
  syncConfig(o: CandidateOrder, cfg: { included: boolean; maxRate: Prisma.Decimal | null; allowedServices: string[] } | undefined) {
    const d = this.get(o)
    d.presetIncluded = cfg ? cfg.included : (o.appliedPackagePresetId ? false : null)
    d.maxRate = cfg?.maxRate != null ? Number(cfg.maxRate) : null
    d.allowedServices = cfg ? [...cfg.allowedServices] : null
  }

  skip(orderId: string, s: Skip, stage: string) {
    const d = this.byId.get(orderId)
    if (!d) return
    d.skipCategory = s.category
    d.skipReason = s.reason
    d.trail.push(`${stage}: skip — ${s.reason}`)
  }

  all() { return Array.from(this.byId.values()) }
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
    refresh: null,
  }
  let status: 'COMPLETED' | 'FAILED' | 'ABORTED' = 'COMPLETED'
  let error: string | null = null
  const log = new DecisionLog()
  // Ids still in the candidate set at the final selection (step 5).
  let finalIds: Set<string> | null = null

  // Per-cycle history record (Shipping Batches tab). Best-effort: a failure to
  // write history never stops the cycle itself.
  let runId: string | null = null
  try {
    const run = await prisma.autoProcessRun.create({ data: { status: 'RUNNING', startedAt } })
    runId = run.id
  } catch (e) {
    console.error('[AutoProcess] failed to create run record:', e)
  }

  // Live "what is it doing" status (GET /api/auto-process/status). Fire-and-
  // forget, coalesced, errors swallowed — never awaited by the steps below.
  const activity = new AutoProcessActivityReporter(token, startedAt)
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

  try {
    // ── Step 1: apply default package presets (never overwrite a manual one) ──
    activity.phase('applying_presets', 'Loading Ship By Today Amazon orders…')
    const step1 = await loadCandidates()
    summary.candidates = step1.length
    for (const o of step1) {
      const d = log.get(o)
      const qty = totalQty(o)
      d.trail.push(
        `Step 1: in queue (Amazon, Unshipped, Ship By Today, no label, qty ${qty})` +
        (o.appliedPackagePreset
          ? ` — package preset "${o.appliedPackagePreset.name}" already applied${presetAppliedByHand(o) ? ' by hand' : ' by Auto Process (earlier cycle)'}`
          : qty === 1 ? ' — no package preset yet' : ' — more than one unit, default preset not applied'),
      )
    }
    // Why a preset couldn't be resolved — reused as the skip reason in step 4.
    const noPresetReasons = new Map<string, string>()

    const needsPreset = step1.filter(o => totalQty(o) === 1 && !o.appliedPackagePresetId)
    activity.update(
      `${plural(step1.length, 'order')} in the queue — ${needsPreset.length > 0 ? `${needsPreset.length} need a default preset` : 'none need a default preset'}`,
      needsPreset.length > 0 ? { done: 0, total: needsPreset.length } : null,
    )
    let presetsChecked = 0
    const skuToProduct = await loadSkuToDefaultPresetProduct(
      needsPreset.flatMap(o => o.items.map(i => i.sellerSku).filter((s): s is string => s != null)),
    )
    for (const o of needsPreset) {
      presetsChecked++
      if (presetsChecked % 10 === 0 || presetsChecked === needsPreset.length) {
        activity.update(`${plural(step1.length, 'order')} in the queue — applying default presets`, { done: presetsChecked, total: needsPreset.length })
      }
      const resolved = resolveDefaultPackagePreset(o, skuToProduct)
      if (!resolved.ok) {
        const detail =
          resolved.reason === 'sku_unmapped' ? ` (SKU "${o.items[0]?.sellerSku}" is not mapped to a product)`
          : resolved.reason === 'no_sku' ? ' (no seller SKU on the order item)'
          : ''
        noPresetReasons.set(o.id, `No default package preset${detail}`)
        log.note(o, `Step 1: could not resolve a default package preset${detail}`)
        continue
      }
      // Conditional on "still no preset + still eligible" so a preset a person
      // applies mid-cycle is never overwritten.
      const res = await prisma.order.updateMany({
        where: { id: o.id, appliedPackagePresetId: null, ...autoProcessCandidateWhere() },
        data:  { appliedPackagePresetId: resolved.preset.id, autoProcessAppliedPresetId: resolved.preset.id },
      })
      summary.presetsApplied += res.count
      if (res.count > 0) {
        log.appliedThisCycle.add(o.id)
        const d = log.get(o)
        d.presetId = resolved.preset.id
        d.presetName = resolved.preset.name
        d.presetSource = 'auto_applied'
        d.trail.push(`Step 1: applied default package preset "${resolved.preset.name}"`)
      } else {
        log.note(o, `Step 1: default preset "${resolved.preset.name}" not applied (a preset was set or the order left the queue meanwhile)`)
      }
    }

    // ── Step 2: ShipStation refresh (same as the Refresh ShipStation button) ──
    await assertStillOn(token, 'before the ShipStation refresh')
    activity.phase('refreshing_shipstation',
      `Pulling the latest orders from ShipStation${summary.presetsApplied > 0 ? ` (${plural(summary.presetsApplied, 'preset')} applied in step 1)` : ''}`)
    const refresh = await refreshAllShipStationStores()
    if (!refresh.ok) {
      summary.refresh = { ok: false, message: refresh.error }
      throw new CycleFailure(refresh.error.replace(/^ShipStation refresh failed:\s*/i, ''))
    }
    summary.refreshMessage = refresh.statusError
      ? `${refresh.message} (could not read store statuses: ${refresh.statusError})`
      : refresh.message
    summary.refresh = { ok: true, message: summary.refreshMessage ?? null }

    // ── Step 3: wait 30 seconds after the refresh finishes ───────────────────
    await touchAutoProcessLock(token)
    activity.phase('waiting_after_refresh', 'Giving ShipStation 30 seconds to settle before rate shopping',
      { untilAt: new Date(Date.now() + POST_REFRESH_WAIT_MS) })
    await sleep(POST_REFRESH_WAIT_MS)
    await assertStillOn(token, 'after the ShipStation refresh wait')

    // ── Step 4: rate shop orders whose preset is enabled for Auto Process ────
    activity.phase('rate_shopping', 'Checking package presets on the queue…')
    const configs = await loadPresetConfigs()
    const step4 = await loadCandidates()
    const price4 = await loadPriceCheckSafe(step4, 'Step 4')
    const skips = new Map<string, Skip>()
    const toRateShop: CandidateOrder[] = []

    const setSkip = (o: CandidateOrder, s: Skip, stage: string) => {
      skips.set(o.id, s)
      log.skip(o.id, s, stage)
    }

    for (const o of step4) {
      const isNew = !log.find(o.id)
      log.get(o)
      if (isNew) log.note(o, 'Step 4: entered the queue after step 1 (e.g. pulled in by the ShipStation refresh)')
      log.syncPreset(o)
      log.syncConfig(o, o.appliedPackagePresetId ? configs.get(o.appliedPackagePresetId) : undefined)
      const qty = totalQty(o)
      if (qty !== 1) {
        setSkip(o, { category: 'multi_unit', reason: `More than one unit (qty: ${qty})` }, 'Step 4')
        continue
      }
      const preset = o.appliedPackagePreset
      if (!preset) {
        setSkip(o, { category: 'no_default_preset', reason: noPresetReasons.get(o.id) ?? 'No default package preset' }, 'Step 4')
        continue
      }
      // A preset chosen by a person (not by step 1) is a manual decision —
      // never auto-buy on it; leave the order for manual processing.
      if (presetAppliedByHand(o)) {
        setSkip(o, { category: 'manual_preset', reason: `A package preset was already applied by hand ("${preset.name}")` }, 'Step 4')
        continue
      }
      const cfg = configs.get(preset.id)
      if (!cfg?.included) {
        setSkip(o, { category: 'preset_not_enabled', reason: `Package preset not enabled for auto process ("${preset.name}")` }, 'Step 4')
        continue
      }
      // Possible price mistake: finished goods avg unit cost > sale price.
      // Checked before rate shopping so these orders aren't rate shopped.
      if (price4.ctx) {
        const pc = priceCheckOrder(o, price4.ctx)
        if (pc.kind === 'skip') {
          setSkip(o, { category: 'price_mistake', reason: pc.reason }, 'Step 4')
          continue
        }
        log.note(o, priceCheckNote('Step 4', pc))
      } else if (price4.error) {
        log.note(o, `Step 4: price check not applied — cost lookup failed (${price4.error})`)
      }
      log.note(o,
        `Step 4: preset "${preset.name}" is enabled for Auto Process ` +
        `(max rate ${cfg.maxRate != null ? money(Number(cfg.maxRate)) : 'not set'}; allowed methods: ${fmtServices(cfg.allowedServices)}) — rate shopping`)
      toRateShop.push(o)
    }

    // presetId each order was rate-shopped with — a preset changed mid-cycle
    // invalidates the stored rate for auto-labeling.
    const shoppedWith = new Map<string, string>()
    activity.update(
      toRateShop.length > 0
        ? `Shopping rates for ${plural(toRateShop.length, 'order')} (${step4.length} in the queue)`
        : `No orders to rate shop (${step4.length} in the queue)`,
      toRateShop.length > 0 ? { done: 0, total: toRateShop.length } : null,
    )
    let ratesDone = 0
    if (toRateShop.length > 0) {
      const prep = await prepareAppliedPresetRateShop(false)
      if (!prep.ok) {
        for (const o of toRateShop) {
          log.get(o).rateError = prep.error
          setSkip(o, withManualNote(o, { category: 'rate_shop_failed', reason: `Rate shop failed: ${prep.error}` }), 'Step 4')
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
            ratesDone++
            activity.update(`Shopping rates — ${ratesDone} of ${toRateShop.length} orders`, { done: ratesDone, total: toRateShop.length })
            const d = log.get(o)
            d.rateShopped = true
            d.rateAmount = ev.rateAmount
            d.rateCarrier = ev.rateCarrier
            d.rateService = ev.rateService
            d.rateError = ev.error
            if (ev.error) {
              summary.rateShopFailures++
              setSkip(o, withManualNote(o, { category: 'rate_shop_failed', reason: `Rate shop failed: ${ev.error}` }), 'Step 4')
            } else {
              d.trail.push(
                `Step 4: lowest rate ${ev.rateAmount != null ? money(ev.rateAmount) : '(no amount)'}` +
                ` ${[ev.rateCarrier, ev.rateService].filter(Boolean).join(' ') || '(unknown service)'}`)
              if (o.appliedPackagePresetId) shoppedWith.set(o.id, o.appliedPackagePresetId)
            }
          },
        )
      }
    }

    // ── Step 5: pick orders whose saved winning rate qualifies ───────────────
    await assertStillOn(token, 'before selecting orders for the label batch')
    activity.phase('checking_qualifying',
      `Checking ${plural(shoppedWith.size, 'rate-shopped order')} against allowed methods and max rates`)
    const step5 = await loadCandidates()
    finalIds = new Set(step5.map(o => o.id))
    const qualifying: string[] = []
    // Fresh price-check data for the orders that can still qualify.
    const price5 = await loadPriceCheckSafe(step5.filter(o => shoppedWith.has(o.id)), 'Step 5')

    for (const o of step5) {
      const shoppedPresetId = shoppedWith.get(o.id)
      if (!shoppedPresetId) continue // not rate-shopped OK this cycle — reason (if any) set above
      const preset = o.appliedPackagePreset
      const cfg = preset ? configs.get(preset.id) : undefined
      const qty = totalQty(o)
      const skip = (s: Skip) => { const w = withManualNote(o, s); skips.set(o.id, w); log.skip(o.id, w, 'Step 5') }
      // Record the saved winning rate + the preset rules used for this decision.
      {
        const d = log.get(o)
        log.syncPreset(o)
        log.syncConfig(o, cfg)
        if (o.presetRateAmount != null) d.rateAmount = Number(o.presetRateAmount)
        if (o.presetRateCarrier) d.rateCarrier = o.presetRateCarrier
        if (o.presetRateService) d.rateService = o.presetRateService
        if (o.presetRateError) d.rateError = o.presetRateError
      }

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
      // Re-check the price-mistake rule right before qualifying (no label is
      // bought for a possible price mistake).
      if (price5.ctx) {
        const pc = priceCheckOrder(o, price5.ctx)
        if (pc.kind === 'skip') { skip({ category: 'price_mistake', reason: pc.reason }); continue }
        log.note(o, priceCheckNote('Step 5', pc))
      } else if (price5.error) {
        log.note(o, `Step 5: price check not applied — cost lookup failed (${price5.error})`)
      }
      log.note(o,
        `Step 5: winning rate ${money(amount)} ${service} — method is allowed for "${preset.name}" ` +
        `and ${money(amount)} ≤ max ${money(max)} → qualifies for the label batch`)
      qualifying.push(o.id)
    }

    // ── Final gate + label batch (atomic) ────────────────────────────────────
    // Re-read the switch and the midnight ET cutoff right before creating the
    // batch. If it was turned off mid-cycle (or the cycle crossed midnight),
    // abort without creating a batch.
    await assertStillOn(token, 'before creating the label batch')

    let batchedIds: string[] = []
    if (qualifying.length > 0) {
      activity.phase('creating_batch', `Creating a label batch for ${plural(qualifying.length, 'qualifying order')}`)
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
        // Link the batch to this run — marks it "Auto Processed" (atomic with creation).
        if (runId) {
          await tx.autoProcessRun.update({ where: { id: runId }, data: { labelBatchId: batch.batchId } })
        }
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
        activity.phase('buying_labels', `Label batch started for ${plural(created.totalOrders, 'order')}`,
          { progress: { done: 0, total: created.totalOrders } })
      }
      const batched = new Set(batchedIds)
      for (const id of batchedIds) {
        const d = log.find(id)
        if (d) { d.outcome = 'batched'; d.trail.push('Batch: included in the Auto Process label batch') }
      }
      for (const id of qualifying) {
        if (!batched.has(id) && !skips.has(id)) {
          const s: Skip = { category: 'not_batchable', reason: 'Not eligible for the label batch (rate missing or errored when the batch was created)' }
          skips.set(id, s)
          log.skip(id, s, 'Batch')
        }
      }
    }

    // ── Flag every evaluated-but-not-labeled candidate as SKIPPED ────────────
    const batched = new Set(batchedIds)
    const byId = new Map(step5.map(o => [o.id, o]))
    const toFlag = Array.from(skips.keys()).filter(id => !batched.has(id)).length
    if (toFlag > 0 && batchedIds.length === 0) {
      activity.phase('flagging_skipped', `${plural(toFlag, 'order')} need manual processing${qualifying.length === 0 ? ' — none qualified for a label batch' : ''}`)
    }
    for (const [orderId, s] of Array.from(skips)) {
      if (batched.has(orderId)) continue
      const o = byId.get(orderId)
      const d = log.find(orderId)
      if (!o) { // left the candidate set mid-cycle — leave it alone
        if (d) { d.outcome = 'not_flagged'; d.trail.push('Left the queue before it could be flagged (labeled, batched or moved off Unshipped) — not flagged') }
        continue
      }
      // Guarded by the candidate filter so an order that was labeled / batched
      // / moved off Unshipped in the meantime is not flagged.
      const res = await prisma.order.updateMany({
        where: { id: orderId, ...autoProcessCandidateWhere() },
        data:  { autoProcessStatus: SKIPPED, autoProcessSkipReason: s.reason, autoProcessedAt: new Date() },
      })
      if (res.count === 0) {
        if (d) { d.outcome = 'not_flagged'; d.trail.push('Left the queue before it could be flagged — not flagged') }
        continue
      }
      if (d) { d.outcome = 'skipped'; d.trail.push('Flagged SKIPPED — requires manual processing') }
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
    // Close out orders the cycle never reached a final decision on.
    for (const d of log.all()) {
      if (d.outcome !== 'pending') continue
      if (status !== 'COMPLETED') {
        d.trail.push(`Cycle ${status === 'ABORTED' ? 'stopped' : 'failed'} before a decision${error ? `: ${error}` : ''}`)
      } else if (finalIds && !finalIds.has(d.orderId)) {
        d.outcome = 'left_queue'
        d.trail.push('Left the queue mid-cycle (labeled, batched, shipped or no longer Ship By Today) — no action taken')
      } else {
        d.trail.push('No decision recorded')
      }
    }
    // Let queued phase writes land before the final summary replaces them (bounded).
    await activity.close()
    if (runId) {
      await prisma.autoProcessRun.update({
        where: { id: runId },
        data: {
          status,
          finishedAt: new Date(),
          error,
          summary:    summary as unknown as Prisma.InputJsonValue,
          decisions:  log.all() as unknown as Prisma.InputJsonValue,
        },
      }).catch(e => console.error('[AutoProcess] failed to save run record:', e))
    }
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

  return { ran: true, status, error, summary, runId }
}
