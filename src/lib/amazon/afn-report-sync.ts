/**
 * FBA (AFN) order sync via the SP-API Reports API — one small, bounded step at
 * a time, with all progress persisted in amazon_sync_cursors.
 *
 * Why: the old GetOrders-based AFN sync fetched an unbounded time window in one
 * run and wrote nothing until every page was in memory, so any window with more
 * than ~24 pages could never finish inside 300s (see the 2026-12-22 audit).
 *
 * Two streams per active Amazon account, each with its own cursor:
 *   afn-orders     GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL
 *                  → orders + order_items (status, items, prices)
 *   afn-shipments  GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL
 *                  → afn_shipment_dates + orders.shippedAt (real ship date)
 *
 * Cursor phases (one step per call to `step`, several steps per invocation
 * while the time budget lasts):
 *   IDLE       → request a report for [windowStart − overlap, min(windowStart + 7d, now − lag)]
 *   REQUESTED  → check the report status once (no in-request polling/sleeping)
 *   DONE       → download, decode, parse, stage rows in afn_report_rows
 *   INGESTING  → apply one batch of whole orders + advance rowOffset in ONE transaction
 *   (finished) → delete staged rows and move windowStart to windowEnd in ONE
 *                transaction — also for empty windows
 *
 * Safety properties:
 *  - Killable anywhere: data writes and the cursor's progress commit together;
 *    re-staging is idempotent (deterministic row numbers + skipDuplicates).
 *  - One order's rows are never split across transactions (groupNum ranges).
 *  - A DB lease on the cursor row stops two invocations working the same cursor;
 *    every cursor write is guarded by the lease owner.
 *  - The deadline is checked before every step, and the SP-API client gives up
 *    on retries that would cross it.
 *  - Failures are counted on the cursor (consecutiveFailures/lastError) and
 *    returned to the caller, which fails the cron run. A routine CANCELLED
 *    (no-data) report is not a failure — see CANCELLED_AS_EMPTY_AFTER.
 */
import { randomUUID } from 'crypto'
import {
  decodeReportDocument, layoutForStaging, parseAllOrdersReport, parseShipmentsReport,
  type AfnOrderRow, type AfnShipmentRow, type StagedRow,
} from './afn-report-parse'
import {
  planOrderBatch, planShipmentBatch,
  type ExistingOrder, type ItemInsertPlan, type ItemUpdatePlan, type NewOrderPlan, type OrderUpdatePlan,
} from './afn-report-plan'

// ─── Configuration ───────────────────────────────────────────────────────────

/** Backfill start: the AFN data in the DB stops at 2026-12-02 10:58 ET. */
export const AFN_SEED = new Date('2026-12-02T00:00:00-05:00')

export type StreamName = 'afn-orders' | 'afn-shipments'
export const AFN_STREAMS: StreamName[] = ['afn-orders', 'afn-shipments']

interface StreamConfig {
  reportType: string
  /** Re-read this much before the committed mark (catches late-arriving data). */
  overlapMs: number
  /** Don't request a new report until at least this much new time has passed. */
  minWindowMs: number
  /** Max span per report. Amazon allows 30 days; smaller keeps documents small. */
  maxWindowMs: number
  /** End the window this far before now (Amazon requires the end to be in the past). */
  lagMs: number
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

export const STREAM_CONFIG: Record<StreamName, StreamConfig> = {
  'afn-orders': {
    reportType: 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL',
    overlapMs: 2 * HOUR,
    minWindowMs: 15 * MIN,
    maxWindowMs: 7 * DAY,
    lagMs: 10 * MIN,
  },
  'afn-shipments': {
    reportType: 'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL',
    overlapMs: 24 * HOUR,
    minWindowMs: 60 * MIN,
    maxWindowMs: 7 * DAY,
    lagMs: 10 * MIN,
  },
}

/** Lease outlives the 300s function limit, so a killed run's lease expires before the next 15-min tick. */
export const LEASE_MS = 360_000
/** Don't start a cheap step (API call / cursor write) with less than this left. */
const STEP_MIN_REMAINING_MS = 25_000
/** Download + parse + stage needs more headroom. */
const DOWNLOAD_MIN_REMAINING_MS = 60_000
/** One ingest batch transaction. */
const BATCH_MIN_REMAINING_MS = 30_000
/** Don't check a just-requested report sooner than this. */
const REPORT_CHECK_MIN_AGE_MS = 30_000
/** Re-check an in-progress report at most this often within one invocation. */
const REPORT_RECHECK_MS = 60_000
/** A report still IN_QUEUE/IN_PROGRESS after this is treated as stuck and re-requested. */
const REPORT_STUCK_MS = 2 * HOUR
/**
 * Amazon auto-CANCELS a report when there is no data for the period. This is
 * routine, so a CANCELLED report is NOT counted as a failure: the cursor goes
 * back to IDLE (requestAttempts + 1) and the report is re-requested on the next
 * invocation. After this many CANCELLED results for the same windowStart the
 * window is treated as empty and committed, so a genuinely empty window can't
 * stall the cursor forever.
 */
const CANCELLED_AS_EMPTY_AFTER = 3
const STAGE_CHUNK = 1000
const DEFAULT_BATCH_GROUPS = 500
/** Staged rows of abandoned reports are purged after this. */
const STAGED_ORPHAN_MS = 3 * DAY
const MAX_TX_RETRIES = 4

// ─── Ports (implemented by afn-report-store.ts and by test fakes) ───────────

export interface CursorState {
  id: string
  accountId: string
  stream: string
  windowStart: Date
  windowEnd: Date | null
  requestStart: Date | null
  phase: string
  reportId: string | null
  reportDocumentId: string | null
  reportRequestedAt: Date | null
  requestAttempts: number
  rowOffset: number
  totalGroups: number | null
  leaseOwner: string | null
  leaseUntil: Date | null
  lastAttemptAt: Date | null
  lastAdvancedAt: Date | null
  lastSuccessAt: Date | null
  consecutiveFailures: number
  lastError: string | null
  lastFailureAt: Date | null
}

export type CursorPatch = Partial<Omit<CursorState, 'id' | 'accountId' | 'stream' | 'leaseOwner' | 'leaseUntil' | 'consecutiveFailures'>> & { consecutiveFailures?: number }

export interface AccountRef { id: string; sellerId: string; marketplaceId: string }

export class LeaseLostError extends Error {
  constructor(cursorId: string) { super(`Lease lost on sync cursor ${cursorId} (another invocation took over)`) }
}

export interface NewOrderRow extends NewOrderPlan { olmNumber: number }

export interface AfnSyncTx {
  /** Locks the cursor row; throws LeaseLostError if we no longer hold the lease. */
  guardLease(cursorId: string, owner: string): Promise<void>
  /** Loads (and row-locks) existing amazon orders with their items. */
  loadOrders(accountId: string, amazonOrderIds: string[]): Promise<ExistingOrder[]>
  loadShipmentDates(accountId: string, amazonOrderIds: string[]): Promise<Map<string, Date>>
  /** Loads (and row-locks) existing AFN amazon orders for a shipments batch. */
  loadOrdersForShip(accountId: string, amazonOrderIds: string[]): Promise<{ id: string; amazonOrderId: string; shippedAt: Date | null }[]>
  maxOlmNumber(): Promise<number | null>
  /** Inserts orders; returns amazonOrderId → new order id. Must throw on any unique violation. */
  insertOrders(accountId: string, rows: NewOrderRow[], now: Date): Promise<Map<string, string>>
  updateOrders(rows: OrderUpdatePlan[], now: Date): Promise<void>
  insertItems(rows: ItemInsertPlan[]): Promise<void>
  updateItems(rows: ItemUpdatePlan[]): Promise<void>
  insertShipmentDates(accountId: string, rows: { amazonOrderId: string; shipmentDate: Date }[]): Promise<void>
  updateShipmentDates(accountId: string, rows: { amazonOrderId: string; shipmentDate: Date }[]): Promise<void>
  updateOrderShippedAt(rows: { id: string; shippedAt: Date }[]): Promise<void>
  /** Guarded by lease owner; throws LeaseLostError if not held. */
  updateCursor(cursorId: string, owner: string, patch: CursorPatch): Promise<void>
  deleteStaged(reportId: string): Promise<void>
}

export interface AfnSyncStore {
  listActiveAccounts(): Promise<AccountRef[]>
  ensureCursors(pairs: { accountId: string; stream: StreamName }[], seed: Date): Promise<void>
  listCursors(accountIds: string[]): Promise<CursorState[]>
  /** Atomically take the lease if free/expired (or already ours). Returns the fresh row or null. */
  acquireLease(cursorId: string, owner: string, now: Date, until: Date): Promise<CursorState | null>
  releaseLease(cursorId: string, owner: string): Promise<void>
  /** Guarded by lease owner; returns false if the lease is no longer held. */
  updateCursor(cursorId: string, owner: string, patch: CursorPatch): Promise<boolean>
  recordFailure(cursorId: string, owner: string, message: string, now: Date): Promise<void>
  /** Idempotent: re-staging the same (reportId,rowNum) is a no-op. */
  stageRows(reportId: string, rows: StagedRow<unknown>[]): Promise<void>
  /** Number of rows already staged for a report (chunks commit atomically and in order, so they form a prefix). */
  countStaged(reportId: string): Promise<number>
  readStaged(reportId: string, fromGroup: number, toGroup: number): Promise<StagedRow<unknown>[]>
  purgeStaged(olderThan: Date, keepReportIds: string[]): Promise<number>
  transaction<T>(fn: (tx: AfnSyncTx) => Promise<T>): Promise<T>
}

export interface ReportsApi {
  createReport(p: { reportType: string; marketplaceId: string; dataStartTime: Date; dataEndTime: Date }): Promise<string>
  getReport(reportId: string): Promise<{ processingStatus: string; reportDocumentId?: string | null }>
  getReportDocument(reportDocumentId: string): Promise<{ url: string; compressionAlgorithm?: string | null }>
  download(url: string, timeoutMs: number): Promise<Buffer>
}

export interface AfnSyncDeps {
  store: AfnSyncStore
  apiFor(account: AccountRef): ReportsApi
  now(): number
  /** Absolute epoch-ms; no step starts unless enough budget remains before it. */
  deadlineMs: number
  ownerId?: string
  batchGroups?: number
  log?: (msg: string) => void
}

export interface CursorResult {
  accountId: string
  sellerId: string
  stream: string
  phase: string
  dataCurrentThrough: string
  rowOffset: number
  totalGroups: number | null
  actions: string[]
  busy?: boolean
  error?: string
}

export interface AfnSyncResult {
  steps: number
  deadlineReached: boolean
  cursors: CursorResult[]
  failures: { accountId: string; stream: string; error: string }[]
}

// ─── Engine ──────────────────────────────────────────────────────────────────

type Outcome = 'progress' | 'wait' | 'idle' | 'deadline'

interface Work {
  c: CursorState
  account: AccountRef
  api: ReportsApi
  res: CursorResult
  done: boolean
  notBefore: number
}

export async function runAfnReportSync(deps: AfnSyncDeps): Promise<AfnSyncResult> {
  const owner = deps.ownerId ?? randomUUID()
  const log = deps.log ?? ((m: string) => console.log(m))
  const { store } = deps
  const result: AfnSyncResult = { steps: 0, deadlineReached: false, cursors: [], failures: [] }

  const accounts = await store.listActiveAccounts()
  if (accounts.length === 0) return result
  await store.ensureCursors(accounts.flatMap(a => AFN_STREAMS.map(stream => ({ accountId: a.id, stream }))), AFN_SEED)
  const byAccount = new Map(accounts.map(a => [a.id, a]))
  const cursors = (await store.listCursors(accounts.map(a => a.id)))
    .filter(c => (AFN_STREAMS as string[]).includes(c.stream))
    // Fairness: least recently attempted first (never-attempted first), orders before shipments.
    .sort((a, b) =>
      (a.lastAttemptAt?.getTime() ?? 0) - (b.lastAttemptAt?.getTime() ?? 0) ||
      AFN_STREAMS.indexOf(a.stream as StreamName) - AFN_STREAMS.indexOf(b.stream as StreamName))

  try {
    const n = await store.purgeStaged(new Date(deps.now() - STAGED_ORPHAN_MS), cursors.map(c => c.reportId).filter((x): x is string => !!x))
    if (n > 0) log(`[afn-sync] purged ${n} orphaned staged rows`)
  } catch (e) {
    log(`[afn-sync] staged-row purge failed (ignored): ${errMsg(e)}`)
  }

  const work: Work[] = []
  const apis = new Map<string, ReportsApi>()
  for (const c0 of cursors) {
    const account = byAccount.get(c0.accountId)!
    const res: CursorResult = {
      accountId: c0.accountId, sellerId: account.sellerId, stream: c0.stream, phase: c0.phase,
      dataCurrentThrough: c0.windowStart.toISOString(), rowOffset: c0.rowOffset, totalGroups: c0.totalGroups, actions: [],
    }
    result.cursors.push(res)
    const now = deps.now()
    const c = await store.acquireLease(c0.id, owner, new Date(now), new Date(now + LEASE_MS))
    if (!c) { res.busy = true; res.actions.push('skipped: leased by another invocation'); continue }
    if (!apis.has(account.id)) apis.set(account.id, deps.apiFor(account))
    work.push({ c, account, api: apis.get(account.id)!, res, done: false, notBefore: 0 })
  }

  try {
    let progressed = true
    while (progressed) {
      progressed = false
      for (const w of work) {
        if (w.done || w.notBefore > deps.now()) continue
        let outcome: Outcome
        try {
          outcome = await step(deps, owner, w, log)
        } catch (e) {
          w.done = true
          if (e instanceof LeaseLostError) {
            w.res.actions.push('stopped: lease lost')
            log(`[afn-sync] ${w.c.stream} ${w.account.sellerId}: ${e.message}`)
            continue
          }
          const msg = errMsg(e)
          w.res.error = msg
          result.failures.push({ accountId: w.c.accountId, stream: w.c.stream, error: msg })
          log(`[afn-sync] ${w.c.stream} ${w.account.sellerId} FAILED in ${w.c.phase}: ${msg}`)
          try { await store.recordFailure(w.c.id, owner, msg, new Date(deps.now())) } catch (e2) {
            log(`[afn-sync] could not record failure: ${errMsg(e2)}`)
          }
          continue
        }
        // Not enough budget for THIS cursor's next step; others may still fit a cheaper one.
        if (outcome === 'deadline') { result.deadlineReached = true; w.done = true; continue }
        if (outcome === 'progress') { progressed = true; result.steps++ }
        if (outcome === 'idle') w.done = true
      }
    }
  } finally {
    for (const w of work) {
      w.res.phase = w.c.phase
      w.res.dataCurrentThrough = w.c.windowStart.toISOString()
      w.res.rowOffset = w.c.rowOffset
      w.res.totalGroups = w.c.totalGroups
      try { await store.releaseLease(w.c.id, owner) } catch (e) { log(`[afn-sync] lease release failed: ${errMsg(e)}`) }
    }
  }
  return result
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function remaining(deps: AfnSyncDeps): number {
  return deps.deadlineMs - deps.now()
}

async function save(deps: AfnSyncDeps, owner: string, w: Work, patch: CursorPatch) {
  const ok = await deps.store.updateCursor(w.c.id, owner, patch)
  if (!ok) throw new LeaseLostError(w.c.id)
  Object.assign(w.c, patch)
}

const RESET_REPORT: CursorPatch = {
  phase: 'IDLE', reportId: null, reportDocumentId: null, reportRequestedAt: null,
  windowEnd: null, requestStart: null, rowOffset: 0, totalGroups: null,
}

async function step(deps: AfnSyncDeps, owner: string, w: Work, log: (m: string) => void): Promise<Outcome> {
  const cfg = STREAM_CONFIG[w.c.stream as StreamName]
  const now = deps.now()
  const tag = `[afn-sync] ${w.c.stream} ${w.account.sellerId}`

  if (w.c.phase !== 'IDLE' && !w.c.reportId) {
    const bad = w.c.phase
    await save(deps, owner, w, RESET_REPORT)
    throw new Error(`Cursor in phase ${bad} without a reportId; reset to IDLE`)
  }

  switch (w.c.phase) {
    case 'IDLE': {
      const start = w.c.windowStart.getTime()
      const end = Math.min(start + cfg.maxWindowMs, now - cfg.lagMs)
      if (end - start < cfg.minWindowMs) { w.res.actions.push('caught up'); return 'idle' }
      if (remaining(deps) < STEP_MIN_REMAINING_MS) return 'deadline'
      const requestStart = Math.max(AFN_SEED.getTime(), start - cfg.overlapMs)
      const reportId = await w.api.createReport({
        reportType: cfg.reportType, marketplaceId: w.account.marketplaceId,
        dataStartTime: new Date(requestStart), dataEndTime: new Date(end),
      })
      await save(deps, owner, w, {
        ...RESET_REPORT, phase: 'REQUESTED', reportId, reportRequestedAt: new Date(deps.now()),
        requestStart: new Date(requestStart), windowEnd: new Date(end),
      })
      w.notBefore = deps.now() + REPORT_CHECK_MIN_AGE_MS
      w.res.actions.push(`requested ${reportId} ${new Date(requestStart).toISOString()} → ${new Date(end).toISOString()}`)
      log(`${tag}: requested report ${reportId} [${new Date(requestStart).toISOString()}, ${new Date(end).toISOString()}]`)
      return 'progress'
    }

    case 'REQUESTED': {
      const requestedAt = w.c.reportRequestedAt?.getTime() ?? 0
      if (now - requestedAt < REPORT_CHECK_MIN_AGE_MS) { w.notBefore = requestedAt + REPORT_CHECK_MIN_AGE_MS; return 'wait' }
      if (remaining(deps) < STEP_MIN_REMAINING_MS) return 'deadline'
      const r = await w.api.getReport(w.c.reportId!)
      const status = r.processingStatus
      if (status === 'DONE') {
        if (!r.reportDocumentId) throw new Error(`Report ${w.c.reportId} is DONE but has no reportDocumentId`)
        await save(deps, owner, w, { phase: 'DONE', reportDocumentId: r.reportDocumentId })
        w.res.actions.push(`report ${w.c.reportId} DONE`)
        return 'progress'
      }
      if (status === 'IN_QUEUE' || status === 'IN_PROGRESS') {
        if (now - requestedAt > REPORT_STUCK_MS) {
          const id = w.c.reportId
          await save(deps, owner, w, RESET_REPORT)
          throw new Error(`Report ${id} still ${status} after ${Math.round((now - requestedAt) / MIN)} min; will re-request`)
        }
        w.notBefore = deps.now() + REPORT_RECHECK_MS
        w.res.actions.push(`report ${status}`)
        return 'wait'
      }
      if (status === 'CANCELLED') {
        const attempts = w.c.requestAttempts + 1
        if (attempts >= CANCELLED_AS_EMPTY_AFTER) {
          log(`${tag}: report CANCELLED ${attempts}× for window starting ${w.c.windowStart.toISOString()} — Amazon cancels reports with no data; committing the window as empty`)
          w.res.actions.push(`CANCELLED ${attempts}× → window committed as empty`)
          await commitWindow(deps, owner, w)
          return 'progress'
        }
        // Routine (no data), not a failure: don't touch consecutiveFailures. 'idle'
        // stops this cursor for the rest of the invocation, so the re-request
        // happens on the next tick and the 3 attempts stay spaced across ticks.
        const id = w.c.reportId
        await save(deps, owner, w, { ...RESET_REPORT, requestAttempts: attempts })
        w.res.actions.push(`report ${id} CANCELLED (attempt ${attempts}/${CANCELLED_AS_EMPTY_AFTER}); will re-request next run`)
        log(`${tag}: report ${id} CANCELLED by Amazon (attempt ${attempts}/${CANCELLED_AS_EMPTY_AFTER}); will re-request next run`)
        return 'idle'
      }
      const id = w.c.reportId
      await save(deps, owner, w, RESET_REPORT)
      throw new Error(`Report ${id} ended with status ${status}; will re-request`)
    }

    case 'DONE': {
      if (!w.c.reportDocumentId) {
        await save(deps, owner, w, { phase: 'REQUESTED' })
        throw new Error(`Report ${w.c.reportId} in DONE without a document id; re-checking status`)
      }
      if (remaining(deps) < DOWNLOAD_MIN_REMAINING_MS) return 'deadline'
      const doc = await w.api.getReportDocument(w.c.reportDocumentId!)
      const timeout = Math.max(5_000, Math.min(60_000, remaining(deps) - 20_000))
      const raw = await w.api.download(doc.url, timeout)
      const text = decodeReportDocument(raw, doc.compressionAlgorithm)
      let staged: StagedRow<unknown>[]
      let totalGroups: number
      if (w.c.stream === 'afn-orders') {
        const { rows, stats } = parseAllOrdersReport(text)
        const l = layoutForStaging<AfnOrderRow>(rows, r => r.line)
        staged = l.staged; totalGroups = l.totalGroups
        w.res.actions.push(`parsed ${stats.totalLines} lines: kept ${stats.kept}, MFN ${stats.skippedMfn}, non-Amazon ${stats.skippedNonAmazon}, invalid ${stats.skippedInvalid}; ${totalGroups} orders`)
      } else {
        const { rows, stats } = parseShipmentsReport(text)
        const l = layoutForStaging<AfnShipmentRow>(rows, () => 0)
        staged = l.staged; totalGroups = l.totalGroups
        w.res.actions.push(`parsed ${stats.totalLines} shipment lines: ${totalGroups} orders, non-Amazon ${stats.skippedNonAmazon}, invalid ${stats.skippedInvalid}`)
      }
      // Resume after a previous partial attempt: chunks commit atomically and in
      // row order, so what is staged is a prefix. Re-staging overlap is a no-op.
      const already = await deps.store.countStaged(w.c.reportId!)
      for (let i = Math.min(already, staged.length); i < staged.length; i += STAGE_CHUNK) {
        if (remaining(deps) < STEP_MIN_REMAINING_MS) return 'deadline'
        await deps.store.stageRows(w.c.reportId!, staged.slice(i, i + STAGE_CHUNK))
      }
      if (totalGroups === 0) {
        w.res.actions.push('empty window committed')
        await commitWindow(deps, owner, w)
        return 'progress'
      }
      await save(deps, owner, w, { phase: 'INGESTING', rowOffset: 0, totalGroups })
      log(`${tag}: staged ${staged.length} rows / ${totalGroups} orders from ${w.c.reportId}`)
      return 'progress'
    }

    case 'INGESTING': {
      const total = w.c.totalGroups ?? 0
      if (w.c.rowOffset >= total) {
        if (remaining(deps) < STEP_MIN_REMAINING_MS) return 'deadline'
        await commitWindow(deps, owner, w)
        return 'progress'
      }
      if (remaining(deps) < BATCH_MIN_REMAINING_MS) return 'deadline'
      const g0 = w.c.rowOffset
      const g1 = Math.min(total, g0 + (deps.batchGroups ?? DEFAULT_BATCH_GROUPS))
      const staged = await deps.store.readStaged(w.c.reportId!, g0, g1)
      const groupsPresent = new Set(staged.map(r => r.groupNum)).size
      if (groupsPresent !== g1 - g0) {
        // Staged rows went missing (e.g. deleted by hand). Never commit a window
        // with holes: drop what's left and re-download/re-stage from scratch.
        const rid = w.c.reportId!
        await deps.store.transaction(async tx => {
          await tx.guardLease(w.c.id, owner)
          await tx.deleteStaged(rid)
          await tx.updateCursor(w.c.id, owner, { phase: 'DONE', rowOffset: 0, totalGroups: null })
        })
        Object.assign(w.c, { phase: 'DONE', rowOffset: 0, totalGroups: null })
        throw new Error(`Staged rows missing for ${rid} (groups ${g0}-${g1 - 1}: ${groupsPresent}/${g1 - g0} present); re-staging`)
      }
      const stats = w.c.stream === 'afn-orders'
        ? await ingestOrders(deps, owner, w, staged as StagedRow<AfnOrderRow>[], g1)
        : await ingestShipments(deps, owner, w, staged as StagedRow<AfnShipmentRow>[], g1)
      w.c.rowOffset = g1
      w.res.actions.push(`ingested orders ${g0}-${g1 - 1}/${total}: ${stats}`)
      if (g1 >= total && remaining(deps) >= STEP_MIN_REMAINING_MS) await commitWindow(deps, owner, w)
      return 'progress'
    }

    default: {
      const bad = w.c.phase
      await save(deps, owner, w, RESET_REPORT)
      throw new Error(`Unknown cursor phase '${bad}', reset to IDLE`)
    }
  }
}

/** Finish a window: drop its staged rows and advance the committed mark, atomically. */
async function commitWindow(deps: AfnSyncDeps, owner: string, w: Work) {
  const end = w.c.windowEnd
  if (!end) throw new Error('commitWindow without windowEnd')
  const now = new Date(deps.now())
  const patch: CursorPatch = {
    ...RESET_REPORT,
    windowStart: end,
    requestAttempts: 0,
    lastAdvancedAt: now,
    lastSuccessAt: now,
    consecutiveFailures: 0,
    lastError: null,
  }
  const reportId = w.c.reportId
  await deps.store.transaction(async tx => {
    await tx.guardLease(w.c.id, owner)
    if (reportId) await tx.deleteStaged(reportId)
    await tx.updateCursor(w.c.id, owner, patch)
  })
  Object.assign(w.c, patch)
  w.res.actions.push(`window committed: data current through ${end.toISOString()}`)
}

function isRetryableTxError(e: unknown): boolean {
  const code = (e as { code?: string })?.code
  // P2002 unique violation (olmNumber race with the MFN/BackMarket sync), P2034 write conflict/deadlock.
  return code === 'P2002' || code === 'P2034' || /olmNumber|deadlock detected|could not serialize/i.test(errMsg(e))
}

async function withTxRetry<T>(deps: AfnSyncDeps, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (e instanceof LeaseLostError || attempt >= MAX_TX_RETRIES || !isRetryableTxError(e)) throw e
      if (remaining(deps) < BATCH_MIN_REMAINING_MS / 2) throw e
    }
  }
}

function groupStaged<P extends { orderId: string }>(rows: StagedRow<P>[]): { orderId: string; rows: P[] }[] {
  const out: { orderId: string; rows: P[] }[] = []
  let cur: { orderId: string; rows: P[] } | null = null
  let curGroup = -1
  for (const r of [...rows].sort((a, b) => a.rowNum - b.rowNum)) {
    if (!cur || r.groupNum !== curGroup) {
      cur = { orderId: r.orderId, rows: [] }
      curGroup = r.groupNum
      out.push(cur)
    }
    cur.rows.push(r.payload)
  }
  return out
}

async function ingestOrders(deps: AfnSyncDeps, owner: string, w: Work, staged: StagedRow<AfnOrderRow>[], nextOffset: number): Promise<string> {
  const groups = groupStaged(staged)
  const ids = groups.map(g => g.orderId)
  return withTxRetry(deps, () => deps.store.transaction(async tx => {
    await tx.guardLease(w.c.id, owner)
    const now = new Date(deps.now())
    const existing = new Map((await tx.loadOrders(w.c.accountId, ids)).map(o => [o.amazonOrderId, o]))
    const shipDates = await tx.loadShipmentDates(w.c.accountId, ids)
    const plan = planOrderBatch({ groups, existing, shipDates })

    const itemInserts: ItemInsertPlan[] = [...plan.itemInserts]
    if (plan.newOrders.length > 0) {
      const base = (await tx.maxOlmNumber()) ?? 999
      const rows: NewOrderRow[] = plan.newOrders.map((o, i) => ({ ...o, olmNumber: base + 1 + i }))
      const idMap = await tx.insertOrders(w.c.accountId, rows, now)
      for (const o of plan.newOrders) {
        const orderId = idMap.get(o.amazonOrderId)
        if (!orderId) throw new Error(`insertOrders did not return an id for ${o.amazonOrderId}`)
        for (const v of o.items) itemInserts.push({ orderId, values: v })
      }
    }
    if (itemInserts.length) await tx.insertItems(itemInserts)
    if (plan.orderUpdates.length) await tx.updateOrders(plan.orderUpdates, now)
    if (plan.itemUpdates.length) await tx.updateItems(plan.itemUpdates)
    await tx.updateCursor(w.c.id, owner, { rowOffset: nextOffset })
    return `${plan.newOrders.length} new, ${plan.orderUpdates.length} updated orders, ${itemInserts.length} new / ${plan.itemUpdates.length} updated items` +
      (plan.skipped.length ? `, ${plan.skipped.length} skipped` : '') +
      (plan.ambiguousItems ? `, ${plan.ambiguousItems} ambiguous items left unchanged` : '')
  }))
}

async function ingestShipments(deps: AfnSyncDeps, owner: string, w: Work, staged: StagedRow<AfnShipmentRow>[], nextOffset: number): Promise<string> {
  const rows = staged.map(s => s.payload)
  const ids = Array.from(new Set(rows.map(r => r.orderId)))
  return withTxRetry(deps, () => deps.store.transaction(async tx => {
    await tx.guardLease(w.c.id, owner)
    const existingDates = await tx.loadShipmentDates(w.c.accountId, ids)
    const orders = await tx.loadOrdersForShip(w.c.accountId, ids)
    const plan = planShipmentBatch({ rows, existingDates, orders })
    if (plan.newDates.length) await tx.insertShipmentDates(w.c.accountId, plan.newDates)
    if (plan.changedDates.length) await tx.updateShipmentDates(w.c.accountId, plan.changedDates)
    if (plan.orderShippedAt.length) await tx.updateOrderShippedAt(plan.orderShippedAt)
    await tx.updateCursor(w.c.id, owner, { rowOffset: nextOffset })
    return `${plan.newDates.length} new / ${plan.changedDates.length} earlier ship dates, ${plan.orderShippedAt.length} orders.shippedAt set`
  }))
}

// ─── Freshness (shared by the watchdog and the FBA Sales page) ──────────────

export interface StreamHealth {
  accountId: string
  sellerId: string
  stream: StreamName
  /** Committed "data current through"; null if the cursor doesn't exist yet. */
  dataCurrentThrough: Date | null
  lastAdvancedAt: Date | null
  lastSuccessAt: Date | null
  consecutiveFailures: number
  lastError: string | null
  phase: string | null
}

export function buildStreamHealth(accounts: { id: string; sellerId: string }[], cursors: CursorState[]): StreamHealth[] {
  const out: StreamHealth[] = []
  for (const a of accounts) {
    for (const stream of AFN_STREAMS) {
      const c = cursors.find(x => x.accountId === a.id && x.stream === stream)
      out.push({
        accountId: a.id, sellerId: a.sellerId, stream,
        dataCurrentThrough: c?.windowStart ?? null,
        lastAdvancedAt: c?.lastAdvancedAt ?? null,
        lastSuccessAt: c?.lastSuccessAt ?? null,
        consecutiveFailures: c?.consecutiveFailures ?? 0,
        lastError: c?.lastError ?? null,
        phase: c?.phase ?? null,
      })
    }
  }
  return out
}
