/**
 * End-to-end tests of the FBA report sync state machine against a fake SP-API
 * (token-bucketed createReport, real TSV documents), an in-memory store with
 * real transaction rollback, and a simulated clock + platform kill.
 */
import { AFN_SEED, runAfnReportSync, STREAM_CONFIG, type AfnSyncResult } from '@/lib/amazon/afn-report-sync'
import {
  FakeAmazon, FakeClock, InMemoryAfnStore, KillSignal, KillSwitch, rng, type AmzOrder, type MemOrder,
} from '@/test-support/afn-fakes'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date('2026-12-22T18:30:00-05:00').getTime()
const TICK_MS = 15 * MIN
const PLATFORM_LIMIT_MS = 300_000

const log = () => {}

// ─── World builder ───────────────────────────────────────────────────────────

interface WorldOpts { n: number; seed?: number; from?: number; to?: number; idBase?: number }

function buildWorld(amazon: FakeAmazon, o: WorldOpts) {
  const r = rng(o.seed ?? 42)
  const from = o.from ?? AFN_SEED.getTime() + HOUR
  const to = o.to ?? NOW - 2 * HOUR
  for (let j = 0; j < o.n; j++) {
    const i = j + (o.idBase ?? 0)
    const purchase = from + Math.floor(r() * (to - from) * 0.9)
    const roll = r()
    const status: AmzOrder['status'] = roll < 0.78 ? 'Shipped' : roll < 0.88 ? 'Pending' : roll < 0.95 ? 'Cancelled' : 'Shipping'
    const nItems = 1 + Math.floor(r() * 3)
    const items = Array.from({ length: nItems }, (_, k) => ({
      orderItemId: `${70000000 + i * 10 + k}`,
      asin: `B0${String(i).padStart(5, '0')}${k}`,
      sku: `SKU-${i}-${k}`,
      title: k === 0 ? `Phone ${i} café` : `Case ${i}-${k}`,
      qty: 1 + Math.floor(r() * 3),
      priceCents: 1000 + Math.floor(r() * 50000),
      taxCents: Math.floor(r() * 3000),
      split: r() < 0.15 ? 2 : 1,
      cancelled: status === 'Shipped' && k > 0 && r() < 0.05,
    }))
    const shipAt = purchase + Math.floor(r() * 2 * DAY) + HOUR
    const shipments = status === 'Shipped' ? (r() < 0.2 ? [shipAt, shipAt + DAY] : [shipAt]).map(t => new Date(Math.min(t, to))) : []
    const lastUpdated = Math.min(to, Math.max(purchase + MIN, (shipments[shipments.length - 1]?.getTime() ?? purchase) + Math.floor(r() * DAY)))
    amazon.orders.push({
      orderId: `11${i % 5}-${String(1000000 + i)}-${String(2000000 + i)}`,
      purchaseDate: new Date(purchase), lastUpdated: new Date(lastUpdated), status,
      channel: r() < 0.06 ? 'Merchant' : 'Amazon',
      salesChannel: r() < 0.03 ? 'Non-Amazon' : 'Amazon.com',
      items, shipments,
    })
  }
}

const isIngestable = (o: AmzOrder) => o.channel === 'Amazon' && o.salesChannel !== 'Non-Amazon'

// ─── Driver ──────────────────────────────────────────────────────────────────

interface Env { clock: FakeClock; kill: KillSwitch; store: InMemoryAfnStore; amazon: FakeAmazon }

function makeEnv(opts: { withOrderItemId?: boolean; gzip?: boolean; cp1252?: boolean; rowMs?: number } = {}): Env {
  const clock = new FakeClock(NOW)
  const kill = new KillSwitch()
  const store = new InMemoryAfnStore({ clock, kill, opMs: 8, rowMs: opts.rowMs ?? 1 })
  const amazon = new FakeAmazon({ clock, kill, withOrderItemId: opts.withOrderItemId, gzip: opts.gzip, cp1252: opts.cp1252 })
  return { clock, kill, store, amazon }
}

interface TickLog { start: number; elapsed: number; killed: boolean; result?: AfnSyncResult }

async function tick(env: Env, opts: { budgetMs?: number; batchGroups?: number; killAt?: number | null; owner?: string } = {}): Promise<TickLog> {
  const start = env.clock.now()
  env.kill.reset()
  env.kill.killAt = opts.killAt ?? null
  let result: AfnSyncResult | undefined
  let killed = false
  try {
    result = await runAfnReportSync({
      store: env.store, apiFor: () => env.amazon.api(), now: env.clock.now,
      deadlineMs: start + (opts.budgetMs ?? 230_000), batchGroups: opts.batchGroups ?? 500, log, ownerId: opts.owner,
    })
  } catch (e) {
    if (!(e instanceof KillSignal)) throw e
    killed = true
  }
  if (env.kill.dead) killed = true
  const elapsed = env.clock.now() - start
  env.kill.reset()
  if (env.clock.now() < start + TICK_MS) env.clock.t = start + TICK_MS
  return { start, elapsed, killed, result }
}

/**
 * Caught up = both cursors' committed marks are past every order update /
 * shipment in the Amazon world, and close to now. (In steady state the orders
 * cursor re-requests every tick, so its phase is rarely IDLE at tick end.)
 */
function caughtUp(env: Env): boolean {
  const o = env.store.cursor('afn-orders')
  const s = env.store.cursor('afn-shipments')
  if (!o || !s) return false
  const maxUpd = Math.max(0, ...env.amazon.orders.map(a => a.lastUpdated.getTime()))
  const maxShip = Math.max(0, ...env.amazon.orders.flatMap(a => a.shipments.map(d => d.getTime())))
  const now = env.clock.now()
  return o.windowStart.getTime() > maxUpd && s.windowStart.getTime() > maxShip &&
    now - o.windowStart.getTime() < 45 * MIN && now - s.windowStart.getTime() < 3 * HOUR
}

/** Staged rows may only belong to a report a cursor is currently working on. */
function assertNoOrphanStaging(env: Env) {
  const live = new Set(Array.from(env.store.state.cursors.values()).map(c => c.reportId).filter(Boolean))
  for (const rid of Array.from(env.store.state.staged.keys())) expect(live.has(rid)).toBe(true)
}

async function runUntilCaughtUp(env: Env, opts: { budgetMs?: number; batchGroups?: number; maxTicks?: number } = {}): Promise<TickLog[]> {
  const logs: TickLog[] = []
  for (let i = 0; i < (opts.maxTicks ?? 60) && !caughtUp(env); i++) logs.push(await tick(env, opts))
  return logs
}

/** Normalized DB snapshot (no ids/olm) for comparing two runs. */
function snapshot(store: InMemoryAfnStore) {
  return Array.from(store.state.orders.values())
    .map(o => ({
      amazonOrderId: o.amazonOrderId, orderStatus: o.orderStatus, workflowStatus: o.workflowStatus,
      purchaseDate: o.purchaseDate.toISOString(), shippedAt: o.shippedAt?.toISOString() ?? null, orderTotal: o.orderTotal,
      items: o.items.map(it => ({ ...it, id: undefined })).sort((a, b) => a.orderItemId.localeCompare(b.orderItemId)),
    }))
    .sort((a, b) => a.amazonOrderId.localeCompare(b.amazonOrderId))
}

function assertIntegrity(store: InMemoryAfnStore) {
  const orders = Array.from(store.state.orders.values())
  const keys = orders.map(o => `${o.accountId}|${o.amazonOrderId}|${o.orderSource}`)
  expect(new Set(keys).size).toBe(keys.length)
  const olms = orders.map(o => o.olmNumber).filter(x => x != null)
  expect(new Set(olms).size).toBe(olms.length)
  for (const o of orders) {
    const ids = o.items.map(i => i.orderItemId)
    expect(new Set(ids).size).toBe(ids.length)
  }
}

/** Check the DB against the Amazon world. */
function assertMatchesWorld(env: Env, withIds: boolean) {
  const shipDate = (o: AmzOrder) => o.shipments.length ? new Date(Math.min(...o.shipments.map(d => d.getTime()))) : null
  const ingestable = env.amazon.orders.filter(isIngestable)
  for (const a of ingestable) {
    const db = env.store.findOrder(a.orderId)
    expect(db).toBeDefined()
    const d = db as MemOrder
    const status = a.status === 'Cancelled' ? 'Canceled' : a.status
    expect(d.orderStatus).toBe(status)
    expect(d.workflowStatus).toBe(a.status === 'Shipped' ? 'SHIPPED' : a.status === 'Cancelled' ? 'CANCELLED' : 'PENDING')
    expect(d.purchaseDate.getTime()).toBe(a.purchaseDate.getTime())
    if (a.status === 'Shipped') expect(d.shippedAt?.toISOString()).toBe(shipDate(a)!.toISOString())
    else expect(d.shippedAt).toBeNull()
    for (const it of a.items) {
      const dbItem = withIds ? d.items.find(x => x.orderItemId === it.orderItemId) : d.items.find(x => x.asin === it.asin)
      expect(dbItem).toBeDefined()
      expect(dbItem!.quantityOrdered).toBe(it.cancelled ? 0 : it.qty)
      if (a.status === 'Shipped') expect(dbItem!.itemPrice).toBe(it.cancelled ? null : it.priceCents)
    }
    expect(d.items).toHaveLength(a.items.length)
  }
  for (const a of env.amazon.orders.filter(o => !isIngestable(o))) expect(env.store.findOrder(a.orderId)).toBeUndefined()
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('FBA report sync: 2,500-order backfill in bounded ticks', () => {
  it.each([
    ['without order-item-id (gzip, cp1252)', false, { gzip: true, cp1252: true }],
    ['with order-item-id', true, {}],
  ])('ingests everything %s, every tick inside the 300s platform limit', async (_label, withIds, docOpts) => {
    const env = makeEnv({ withOrderItemId: withIds as boolean, ...(docOpts as object) })
    buildWorld(env.amazon, { n: 2500 })
    const logs = await runUntilCaughtUp(env, { maxTicks: 40 })
    expect(caughtUp(env)).toBe(true)
    for (const l of logs) expect(l.elapsed).toBeLessThan(PLATFORM_LIMIT_MS)
    // ~20 days of backlog in 7-day windows: a handful of 15-minute ticks, i.e. well under the hours budget.
    expect(logs.length).toBeLessThanOrEqual(15)
    assertNoOrphanStaging(env)
    assertIntegrity(env.store)
    assertMatchesWorld(env, withIds as boolean)
    // Every report window ended at least the lag before "now".
    for (const r of env.amazon.requests) expect(r.end.getTime()).toBeLessThanOrEqual(r.at - 10 * MIN)
  })

  it('with a slow DB and a small budget, ingestion spreads over many ticks yet stays bounded and exact', async () => {
    const env = makeEnv({ rowMs: 20 }) // ~100x slower than a real batched write: a 250-order batch takes ~15s+
    buildWorld(env.amazon, { n: 2500, seed: 7 })
    const logs = await runUntilCaughtUp(env, { budgetMs: 90_000, batchGroups: 250, maxTicks: 150 })
    expect(caughtUp(env)).toBe(true)
    // Ingestion really was split across ticks: some tick ended part-way through a report.
    expect(logs.some(l => l.result?.cursors.some(c => c.phase === 'INGESTING' && c.rowOffset > 0 && c.rowOffset < (c.totalGroups ?? 0)))).toBe(true)
    for (const l of logs) expect(l.elapsed).toBeLessThan(PLATFORM_LIMIT_MS)
    assertIntegrity(env.store)
    assertMatchesWorld(env, false)
  })
})

describe('kill/interrupt at any point, then idempotent re-run', () => {
  async function reference() {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 150, seed: 3, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + 9 * DAY })
    await runUntilCaughtUp(env, { batchGroups: 40 })
    return snapshot(env.store)
  }

  it('produces exactly the uninterrupted result for every kill point in the first two ticks', async () => {
    const ref = await reference()
    // Count I/O ops in the first two ticks of an uninterrupted run.
    const env0 = makeEnv(); buildWorld(env0.amazon, { n: 150, seed: 3, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + 9 * DAY })
    const measure = async (env: Env) => {
      const start = env.clock.now(); env.kill.reset()
      await runAfnReportSync({ store: env.store, apiFor: () => env.amazon.api(), now: env.clock.now, deadlineMs: start + 230_000, batchGroups: 40, log })
      const n = env.kill.ops; env.clock.t = start + TICK_MS; return n
    }
    const opsTick1 = await measure(env0)
    const opsTick2 = await measure(env0)
    expect(opsTick1 + opsTick2).toBeGreaterThan(20)

    const points: number[] = []
    for (let k = 1; k <= opsTick1 + opsTick2; k += 1) points.push(k)
    let killedInsideTx = 0
    for (const k of points) {
      const env = makeEnv()
      buildWorld(env.amazon, { n: 150, seed: 3, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + 9 * DAY })
      if (k <= opsTick1) {
        const t = await tick(env, { batchGroups: 40, killAt: k })
        expect(t.killed).toBe(true)
      } else {
        await tick(env, { batchGroups: 40 })
        const t = await tick(env, { batchGroups: 40, killAt: k - opsTick1 })
        expect(t.killed).toBe(true)
      }
      killedInsideTx += env.store.rollbacks
      await runUntilCaughtUp(env, { batchGroups: 40 })
      expect(caughtUp(env)).toBe(true)
      assertIntegrity(env.store)
      expect(snapshot(env.store)).toEqual(ref)
      assertNoOrphanStaging(env)
    }
    // The sweep really did interrupt transactions mid-write (and they rolled back).
    expect(killedInsideTx).toBeGreaterThan(10)
  })

  it('a second overlapping invocation cannot work a leased cursor; the lease expires after a kill', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 50, seed: 5 })
    // Invocation A takes the leases and is killed mid-flight (lease left behind).
    await tick(env, { killAt: 9, owner: 'A' }) // after both leases are taken
    env.clock.t -= TICK_MS - 60_000 // only 1 minute later
    const b = await runAfnReportSync({ store: env.store, apiFor: () => env.amazon.api(), now: env.clock.now, deadlineMs: env.clock.now() + 230_000, log, ownerId: 'B' })
    expect(b.cursors.every(c => c.busy)).toBe(true)
    expect(env.amazon.requests.length).toBeLessThanOrEqual(2)
    env.clock.advance(6 * MIN) // lease (360s) expired
    await runUntilCaughtUp(env)
    expect(caughtUp(env)).toBe(true)
    assertIntegrity(env.store)
  })

  it('olmNumber race with the MFN sync: the batch rolls back and retries with fresh numbers', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 30, seed: 11 })
    let raced = false
    env.store.externalOlms.add(5000)
    env.store.onMaxOlm = max => {
      if (raced) return
      raced = true
      // The MFN cron commits OLM max+1 between our MAX() read and our insert.
      env.store.externalOlms.add((max ?? 999) + 1)
    }
    await runUntilCaughtUp(env)
    expect(raced).toBe(true)
    expect(env.store.rollbacks).toBeGreaterThan(0)
    assertIntegrity(env.store)
    assertMatchesWorld(env, false)
  })
})

describe('cursor progression', () => {
  it('backfills from Dec 2 in ≤7-day windows with overlap, commits empty windows, then stops requesting when caught up', async () => {
    const env = makeEnv()
    // Orders only in Dec 2-4 and Dec 17-20: the Dec 9-16 window is empty.
    buildWorld(env.amazon, { n: 40, seed: 1, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + 2 * DAY })
    buildWorld(env.amazon, { n: 40, seed: 2, idBase: 1000, from: new Date('2026-12-17T00:00:00Z').getTime(), to: new Date('2026-12-20T00:00:00Z').getTime() })
    await runUntilCaughtUp(env)
    const orderReqs = env.amazon.requests.filter(r => r.type === STREAM_CONFIG['afn-orders'].reportType)
    expect(orderReqs[0].start.toISOString()).toBe(AFN_SEED.toISOString())
    expect(orderReqs[0].end.getTime() - orderReqs[0].start.getTime()).toBe(7 * DAY)
    for (let i = 1; i < orderReqs.length; i++) {
      expect(orderReqs[i].start.getTime()).toBe(orderReqs[i - 1].end.getTime() - 2 * HOUR) // overlap re-read
      expect(orderReqs[i].end.getTime() - orderReqs[i].start.getTime()).toBeLessThanOrEqual(7 * DAY + 2 * HOUR)
    }
    const c = env.store.cursor('afn-orders')!
    expect(c.lastAdvancedAt).not.toBeNull()
    expect(env.clock.now() - c.windowStart.getTime()).toBeLessThan(45 * MIN)
    // Caught up: further ticks don't hammer createReport.
    const before = env.amazon.requests.length
    await tick(env)
    expect(env.amazon.requests.length - before).toBeLessThanOrEqual(1)
    assertMatchesWorld(env, false)
  })

  it('CANCELLED (no data) is not a failure: re-requested on a later tick; after 3 for the same window it is committed as empty', async () => {
    const env = makeEnv()
    const type = STREAM_CONFIG['afn-shipments'].reportType
    env.amazon.forcedStatus.push({ type, status: 'CANCELLED' }, { type, status: 'CANCELLED' }, { type, status: 'CANCELLED' })
    const shipReqs = () => env.amazon.requests.filter(r => r.type === type).length
    const ship = () => env.store.cursor('afn-shipments')!
    await tick(env) // creates the cursors and requests the 1st report
    const results: AfnSyncResult[] = []

    // Attempts 1 and 2: cursor back to IDLE with the attempt counted, no failure.
    for (const attempt of [1, 2]) {
      for (let i = 0; i < 4 && ship().requestAttempts < attempt; i++) {
        const before = shipReqs()
        results.push((await tick(env)).result!)
        expect(shipReqs() - before).toBeLessThanOrEqual(1) // never burns through re-requests within one tick
      }
      const s = ship()
      expect(s.requestAttempts).toBe(attempt)
      expect(s.phase).toBe('IDLE')
      expect(s.reportId).toBeNull()
      expect(s.windowStart.getTime()).toBe(AFN_SEED.getTime())
      expect(s.consecutiveFailures).toBe(0)
      expect(s.lastError).toBeNull()
    }
    expect(shipReqs()).toBe(2)

    // Attempt 3: the window is committed as empty and the counters reset.
    for (let i = 0; i < 4 && ship().windowStart.getTime() === AFN_SEED.getTime(); i++) results.push((await tick(env)).result!)
    const s = ship()
    expect(s.windowStart.getTime()).toBeGreaterThan(AFN_SEED.getTime())
    expect(s.requestAttempts).toBe(0)
    expect(s.consecutiveFailures).toBe(0)
    expect(results.flatMap(r => r.failures).filter(f => f.stream === 'afn-shipments')).toHaveLength(0)
  })

  it('two CANCELLED reports plus a real error (429) count as ONE failure, not three', async () => {
    const env = makeEnv()
    const type = STREAM_CONFIG['afn-shipments'].reportType
    env.amazon.forcedStatus.push({ type, status: 'CANCELLED' }, { type, status: 'CANCELLED' }, { type, status: 'CANCELLED' })
    const ship = () => env.store.cursor('afn-shipments')!
    await tick(env) // creates the cursors and requests the 1st report
    for (let i = 0; i < 8 && ship().requestAttempts < 2; i++) await tick(env)
    expect(ship().requestAttempts).toBe(2)
    expect(ship().phase).toBe('IDLE')
    expect(ship().consecutiveFailures).toBe(0)

    env.amazon.failCreate.set(type, 'SP-API error (429): {"errors":[{"code":"QuotaExceeded","message":"You exceeded your quota for the requested resource."}]}')
    const t = await tick(env)
    let s = ship()
    expect(t.result!.failures.some(f => f.stream === 'afn-shipments' && /429/.test(f.error))).toBe(true)
    expect(s.consecutiveFailures).toBe(1)
    expect(s.lastError).toMatch(/429/)
    expect(s.requestAttempts).toBe(2) // a real failure doesn't reset the CANCELLED count

    env.amazon.failCreate.clear()
    for (let i = 0; i < 4 && ship().windowStart.getTime() === AFN_SEED.getTime(); i++) await tick(env)
    s = ship() // 3rd CANCELLED → committed as empty, failures reset
    expect(s.windowStart.getTime()).toBeGreaterThan(AFN_SEED.getTime())
    expect(s.requestAttempts).toBe(0)
    expect(s.consecutiveFailures).toBe(0)
    expect(s.lastError).toBeNull()
  })

  it('FATAL is a failure; the window is re-requested, not skipped', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 20, seed: 9, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + DAY })
    env.amazon.forcedStatus.push({ type: STREAM_CONFIG['afn-orders'].reportType, status: 'FATAL' })
    const t1 = await tick(env); const t2 = await tick(env)
    const fails = [t1, t2].flatMap(t => t.result!.failures)
    expect(fails.some(f => f.stream === 'afn-orders' && /FATAL/.test(f.error))).toBe(true)
    expect(env.store.cursor('afn-orders')!.consecutiveFailures).toBeGreaterThanOrEqual(1)
    await runUntilCaughtUp(env)
    assertMatchesWorld(env, false)
  })
})

describe('staging safety', () => {
  it('never commits a window whose staged rows went missing; it re-stages and ends exact', async () => {
    const env = makeEnv({ rowMs: 200 }) // slow DB so ingestion spans several ticks
    buildWorld(env.amazon, { n: 120, seed: 13, from: AFN_SEED.getTime() + HOUR, to: AFN_SEED.getTime() + 5 * DAY })
    // Run until the orders cursor is INGESTING mid-report.
    for (let i = 0; i < 20; i++) {
      await tick(env, { batchGroups: 10, budgetMs: 70_000 })
      const c = env.store.cursor('afn-orders')!
      if (c.phase === 'INGESTING' && c.rowOffset > 0 && c.rowOffset < (c.totalGroups ?? 0)) break
    }
    const c = env.store.cursor('afn-orders')!
    expect(c.phase).toBe('INGESTING')
    // Someone deletes the staged rows mid-ingest.
    const m = env.store.state.staged.get(c.reportId!)!
    for (const [k, r] of Array.from(m.entries())) if (r.groupNum >= c.rowOffset) m.delete(k)
    const t = await tick(env, { batchGroups: 10 })
    expect(t.result!.failures.some(f => /Staged rows missing/.test(f.error))).toBe(true)
    await runUntilCaughtUp(env, { batchGroups: 10 })
    assertIntegrity(env.store)
    assertMatchesWorld(env, false)
  })
})

describe('failure isolation and propagation', () => {
  it('a shipments-stream failure (missing role) does not block the orders stream and is counted', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 100, seed: 4 })
    env.amazon.failCreate.set(STREAM_CONFIG['afn-shipments'].reportType, 'SP-API error (403): {"errors":[{"code":"Unauthorized","message":"Access to requested resource is denied."}]}')
    const logs: TickLog[] = []
    for (let i = 0; i < 8; i++) logs.push(await tick(env))
    expect(logs.every(l => l.result!.failures.some(f => f.stream === 'afn-shipments'))).toBe(true)
    const o = env.store.cursor('afn-orders')!
    expect(env.clock.now() - o.windowStart.getTime()).toBeLessThan(45 * MIN)
    const s = env.store.cursor('afn-shipments')!
    expect(s.consecutiveFailures).toBe(8)
    expect(s.lastError).toMatch(/403/)
    // Orders are in with provisional ship dates (= purchase date).
    const shipped = env.amazon.orders.filter(a => isIngestable(a) && a.status === 'Shipped')
    for (const a of shipped) expect(env.store.findOrder(a.orderId)!.shippedAt!.getTime()).toBe(a.purchaseDate.getTime())
    // Role granted → authoritative ship dates replace the provisional ones.
    env.amazon.failCreate.clear()
    await runUntilCaughtUp(env)
    assertMatchesWorld(env, false)
    expect(env.store.cursor('afn-shipments')!.consecutiveFailures).toBe(0)
  })

  it('throttled createReport (token bucket exhausted) is reported as a failure, not a hang', async () => {
    const env = makeEnv()
    const api = env.amazon.api()
    for (let i = 0; i < 15; i++) await api.createReport({ reportType: 'X', marketplaceId: 'M', dataStartTime: new Date(NOW - DAY), dataEndTime: new Date(NOW - HOUR) })
    const t = await tick(env)
    expect(t.result!.failures.length).toBeGreaterThan(0)
    expect(t.elapsed).toBeLessThan(PLATFORM_LIMIT_MS)
  })
})

describe('ship dates: order of arrival does not matter', () => {
  it('shipment rows ingested before their orders exist still end up on the orders', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 60, seed: 21 })
    // Block orders until shipments have caught up.
    env.amazon.failCreate.set(STREAM_CONFIG['afn-orders'].reportType, 'temporarily unavailable')
    for (let i = 0; i < 10; i++) await tick(env)
    expect(env.store.state.orders.size).toBe(0)
    expect(env.store.state.shipDates.size).toBeGreaterThan(0)
    env.amazon.failCreate.clear()
    await runUntilCaughtUp(env)
    assertMatchesWorld(env, false)
  })

  it('pre-existing orders keep app-owned data; bogus LastUpdateDate ship dates are corrected; user SKU edits survive', async () => {
    const env = makeEnv()
    buildWorld(env.amazon, { n: 40, seed: 31 })
    const target = env.amazon.orders.find(o => isIngestable(o) && o.status === 'Shipped' && !o.items.some(i => i.cancelled))!
    const bogus = new Date(target.lastUpdated)
    env.store.seedOrder({
      accountId: 'acct1', orderSource: 'amazon', olmNumber: 12345, amazonOrderId: target.orderId, fulfillmentChannel: 'AFN',
      orderStatus: 'Pending', workflowStatus: 'PENDING', purchaseDate: target.purchaseDate, lastUpdateDate: new Date(target.purchaseDate.getTime() + MIN),
      orderTotal: null, currency: 'USD', shipmentServiceLevel: null, shippedAt: bogus,
      shipToCity: 'KEEP ME', shipToState: null, shipToPostal: null, shipToCountry: null,
      items: target.items.map((it, k) => ({ orderItemId: it.orderItemId, asin: it.asin, sellerSku: k === 0 ? 'USER-SWAPPED' : it.sku, title: it.title, quantityOrdered: it.qty, quantityShipped: 0, itemPrice: null, itemTax: null, shippingPrice: null })),
    })
    await runUntilCaughtUp(env)
    const d = env.store.findOrder(target.orderId)!
    expect(d.olmNumber).toBe(12345)
    expect(d.shipToCity).toBe('KEEP ME')
    expect(d.items.find(i => i.asin === target.items[0].asin)!.sellerSku).toBe('USER-SWAPPED')
    expect(d.items.map(i => i.orderItemId).sort()).toEqual(target.items.map(i => i.orderItemId).sort()) // real ids kept, no RPT rows added
    assertMatchesWorld(env, false)
  })
})
