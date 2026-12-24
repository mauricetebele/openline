/**
 * Test doubles for the FBA report sync (used only by src/__tests__). Not
 * imported by application code.
 *
 *  - FakeClock: simulated time; every fake I/O advances it.
 *  - KillSwitch: throws KillSignal at the N-th I/O op and on every op after it
 *    (a killed function does nothing more — not even its `finally` writes).
 *  - InMemoryAfnStore: AfnSyncStore with real transaction semantics (snapshot +
 *    rollback), unique constraints, and per-op latency.
 *  - FakeAmazon: an "Amazon side" order/shipment world plus a ReportsApi that
 *    builds real TSV documents (optionally gzip / cp1252), with a createReport
 *    token bucket (burst 15, 1 per 60s).
 */
import { gzipSync } from 'zlib'
import type { StagedRow } from '@/lib/amazon/afn-report-parse'
import type { ExistingItem, ExistingOrder, ItemInsertPlan, ItemUpdatePlan, OrderUpdatePlan } from '@/lib/amazon/afn-report-plan'
import {
  LeaseLostError,
  type AccountRef, type AfnSyncStore, type AfnSyncTx, type CursorPatch, type CursorState, type NewOrderRow,
  type ReportsApi, type StreamName,
} from '@/lib/amazon/afn-report-sync'

export class FakeClock {
  constructor(public t: number) {}
  now = () => this.t
  advance(ms: number) { this.t += ms }
}

export class KillSignal extends Error { constructor() { super('KILLED (simulated platform timeout)') } }

export class KillSwitch {
  ops = 0
  killAt: number | null = null
  dead = false
  tick(_label: string) {
    this.ops++
    if (this.dead || (this.killAt !== null && this.ops >= this.killAt)) {
      this.dead = true
      throw new KillSignal()
    }
  }
  reset() { this.ops = 0; this.killAt = null; this.dead = false }
}

// ─── In-memory DB ────────────────────────────────────────────────────────────

export interface MemOrder extends ExistingOrder {
  accountId: string
  orderSource: string
  olmNumber: number | null
}

interface MemState {
  cursors: Map<string, CursorState>
  staged: Map<string, Map<number, StagedRow<unknown> & { createdAt: number }>>
  orders: Map<string, MemOrder>
  shipDates: Map<string, Date>
}

function uniqueViolation(target: string): Error {
  return Object.assign(new Error(`Unique constraint failed on the fields: (\`${target}\`)`), { code: 'P2002', meta: { target: [target] } })
}

export interface StoreOptions {
  clock: FakeClock
  kill?: KillSwitch
  /** Latency per DB statement (ms). */
  opMs?: number
  /** Extra latency per row written (ms). */
  rowMs?: number
  accounts?: AccountRef[]
}

export class InMemoryAfnStore implements AfnSyncStore {
  state: MemState = { cursors: new Map(), staged: new Map(), orders: new Map(), shipDates: new Map() }
  accounts: AccountRef[]
  private seq = 0
  /**
   * Hook run inside maxOlmNumber AFTER the max is read (e.g. a concurrent MFN
   * insert committing in between). Numbers in externalOlms belong to rows
   * committed by other transactions: they survive our rollbacks.
   */
  onMaxOlm?: (max: number | null) => void
  externalOlms = new Set<number>()
  txCount = 0
  rollbacks = 0

  constructor(private o: StoreOptions) {
    this.accounts = o.accounts ?? [{ id: 'acct1', sellerId: 'SELLER1', marketplaceId: 'ATVPDKIKX0DER' }]
  }

  private op(label: string, rows = 0) {
    this.o.kill?.tick(label)
    this.o.clock.advance((this.o.opMs ?? 5) + rows * (this.o.rowMs ?? 0.2))
  }
  private id(prefix: string) { return `${prefix}${++this.seq}` }

  // Seeding helpers (no latency)
  seedOrder(o: Omit<MemOrder, 'id' | 'items'> & { items: Omit<ExistingItem, 'id'>[] }): MemOrder {
    const order: MemOrder = { ...o, id: this.id('ord'), items: o.items.map(it => ({ ...it, id: this.id('item') })) }
    this.state.orders.set(order.id, order)
    return order
  }
  findOrder(amazonOrderId: string): MemOrder | undefined {
    return Array.from(this.state.orders.values()).find(o => o.amazonOrderId === amazonOrderId && o.orderSource === 'amazon')
  }
  cursor(stream: StreamName, accountId = 'acct1'): CursorState | undefined {
    return Array.from(this.state.cursors.values()).find(c => c.stream === stream && c.accountId === accountId)
  }

  async listActiveAccounts() { this.op('listActiveAccounts'); return this.accounts }

  async ensureCursors(pairs: { accountId: string; stream: StreamName }[], seed: Date) {
    this.op('ensureCursors')
    for (const p of pairs) {
      if (Array.from(this.state.cursors.values()).some(c => c.accountId === p.accountId && c.stream === p.stream)) continue
      const id = this.id('cur')
      this.state.cursors.set(id, {
        id, accountId: p.accountId, stream: p.stream, windowStart: new Date(seed), windowEnd: null, requestStart: null,
        phase: 'IDLE', reportId: null, reportDocumentId: null, reportRequestedAt: null, requestAttempts: 0,
        rowOffset: 0, totalGroups: null, leaseOwner: null, leaseUntil: null, lastAttemptAt: null,
        lastAdvancedAt: null, lastSuccessAt: null, consecutiveFailures: 0, lastError: null, lastFailureAt: null,
      })
    }
  }

  async listCursors(accountIds: string[]) {
    this.op('listCursors')
    return Array.from(this.state.cursors.values()).filter(c => accountIds.includes(c.accountId)).map(c => ({ ...c }))
  }

  async acquireLease(id: string, owner: string, now: Date, until: Date) {
    this.op('acquireLease')
    const c = this.state.cursors.get(id)!
    if (c.leaseUntil && c.leaseUntil.getTime() >= now.getTime() && c.leaseOwner !== owner) return null
    c.leaseOwner = owner; c.leaseUntil = until; c.lastAttemptAt = now
    return { ...c }
  }

  async releaseLease(id: string, owner: string) {
    this.op('releaseLease')
    const c = this.state.cursors.get(id)!
    if (c.leaseOwner === owner) { c.leaseOwner = null; c.leaseUntil = null }
  }

  private patchCursor(id: string, owner: string, patch: CursorPatch): boolean {
    const c = this.state.cursors.get(id)
    if (!c || c.leaseOwner !== owner) return false
    Object.assign(c, patch)
    return true
  }

  async updateCursor(id: string, owner: string, patch: CursorPatch) {
    this.op('updateCursor')
    return this.patchCursor(id, owner, patch)
  }

  async recordFailure(id: string, owner: string, message: string, now: Date) {
    this.op('recordFailure')
    const c = this.state.cursors.get(id)
    if (!c || c.leaseOwner !== owner) return
    c.consecutiveFailures++; c.lastError = message; c.lastFailureAt = now
  }

  async stageRows(reportId: string, rows: StagedRow<unknown>[]) {
    this.op('stageRows', rows.length)
    const m = this.state.staged.get(reportId) ?? new Map()
    for (const r of rows) if (!m.has(r.rowNum)) m.set(r.rowNum, { ...structuredClone(r), createdAt: this.o.clock.now() })
    this.state.staged.set(reportId, m)
  }

  async countStaged(reportId: string) {
    this.op('countStaged')
    return this.state.staged.get(reportId)?.size ?? 0
  }

  async readStaged(reportId: string, fromGroup: number, toGroup: number) {
    const rows = Array.from(this.state.staged.get(reportId)?.values() ?? [])
      .filter(r => r.groupNum >= fromGroup && r.groupNum < toGroup)
      .sort((a, b) => a.rowNum - b.rowNum)
    this.op('readStaged', rows.length / 10)
    return rows.map(r => structuredClone({ rowNum: r.rowNum, groupNum: r.groupNum, orderId: r.orderId, payload: r.payload }))
  }

  async purgeStaged(olderThan: Date, keep: string[]) {
    this.op('purgeStaged')
    let n = 0
    for (const [rid, m] of Array.from(this.state.staged.entries())) {
      if (keep.includes(rid)) continue
      for (const [k, r] of Array.from(m.entries())) if (r.createdAt < olderThan.getTime()) { m.delete(k); n++ }
      if (m.size === 0) this.state.staged.delete(rid)
    }
    return n
  }

  stagedCount(): number {
    return Array.from(this.state.staged.values()).reduce((s, m) => s + m.size, 0)
  }

  async transaction<T>(fn: (tx: AfnSyncTx) => Promise<T>): Promise<T> {
    this.op('BEGIN')
    this.txCount++
    const snapshot = structuredClone(this.state)
    try {
      const r = await fn(this.makeTx())
      this.op('COMMIT')
      return r
    } catch (e) {
      this.state = snapshot
      this.rollbacks++
      throw e
    }
  }

  private makeTx(): AfnSyncTx {
    const s = this
    const ordersBy = (accountId: string, ids: string[]) =>
      Array.from(s.state.orders.values()).filter(o => o.accountId === accountId && o.orderSource === 'amazon' && ids.includes(o.amazonOrderId))
    return {
      async guardLease(id, owner) {
        s.op('guardLease')
        const c = s.state.cursors.get(id)
        if (!c || c.leaseOwner !== owner) throw new LeaseLostError(id)
      },
      async loadOrders(accountId, ids) {
        const r = ordersBy(accountId, ids)
        s.op('loadOrders', r.length / 10)
        return structuredClone(r)
      },
      async loadShipmentDates(accountId, ids) {
        s.op('loadShipmentDates')
        const m = new Map<string, Date>()
        for (const id of ids) { const d = s.state.shipDates.get(`${accountId}|${id}`); if (d) m.set(id, new Date(d)) }
        return m
      },
      async loadOrdersForShip(accountId, ids) {
        const r = ordersBy(accountId, ids).filter(o => o.fulfillmentChannel === 'AFN')
        s.op('loadOrdersForShip', r.length / 10)
        return r.map(o => ({ id: o.id, amazonOrderId: o.amazonOrderId, shippedAt: o.shippedAt ? new Date(o.shippedAt) : null }))
      },
      async maxOlmNumber() {
        s.op('maxOlm')
        const all = Array.from(s.state.orders.values()).map(o => o.olmNumber).filter((x): x is number => x != null)
        all.push(...Array.from(s.externalOlms))
        const max = all.length ? Math.max(...all) : null
        s.onMaxOlm?.(max)
        return max
      },
      async insertOrders(accountId, rows: NewOrderRow[], now) {
        s.op('insertOrders', rows.length)
        const used = new Set<number | null>([...Array.from(s.state.orders.values()).map(o => o.olmNumber), ...Array.from(s.externalOlms)])
        const keys = new Set(Array.from(s.state.orders.values()).map(o => `${o.accountId}|${o.amazonOrderId}|${o.orderSource}`))
        const out = new Map<string, string>()
        for (const r of rows) {
          if (used.has(r.olmNumber)) throw uniqueViolation('olmNumber')
          const k = `${accountId}|${r.amazonOrderId}|amazon`
          if (keys.has(k)) throw uniqueViolation('accountId,amazonOrderId,orderSource')
          used.add(r.olmNumber); keys.add(k)
          const id = s.id('ord')
          s.state.orders.set(id, {
            id, accountId, amazonOrderId: r.amazonOrderId, orderSource: 'amazon', olmNumber: r.olmNumber,
            fulfillmentChannel: 'AFN', purchaseDate: new Date(r.purchaseDate), items: [], ...structuredClone(r.values),
          })
          void now
          out.set(r.amazonOrderId, id)
        }
        return out
      },
      async updateOrders(rows: OrderUpdatePlan[]) {
        s.op('updateOrders', rows.length)
        for (const r of rows) {
          const o = s.state.orders.get(r.id)
          if (o) Object.assign(o, structuredClone(r.values))
        }
      },
      async insertItems(rows: ItemInsertPlan[]) {
        s.op('insertItems', rows.length)
        for (const r of rows) {
          const o = s.state.orders.get(r.orderId)
          if (!o) throw new Error(`FK violation: order ${r.orderId}`)
          if (o.items.some(it => it.orderItemId === r.values.orderItemId)) throw uniqueViolation('orderId,orderItemId')
          o.items.push({ ...structuredClone(r.values), id: s.id('item') })
        }
      },
      async updateItems(rows: ItemUpdatePlan[]) {
        s.op('updateItems', rows.length)
        for (const r of rows) {
          const o = s.state.orders.get(r.orderId)!
          const it = o.items.find(x => x.id === r.id)!
          if (r.values.orderItemId !== it.orderItemId && o.items.some(x => x.orderItemId === r.values.orderItemId)) throw uniqueViolation('orderId,orderItemId')
          Object.assign(it, structuredClone(r.values))
        }
      },
      async insertShipmentDates(accountId, rows) {
        s.op('insertShipDates', rows.length)
        for (const r of rows) {
          const k = `${accountId}|${r.amazonOrderId}`
          if (s.state.shipDates.has(k)) throw uniqueViolation('accountId,amazonOrderId')
          s.state.shipDates.set(k, new Date(r.shipmentDate))
        }
      },
      async updateShipmentDates(accountId, rows) {
        s.op('updateShipDates', rows.length)
        for (const r of rows) s.state.shipDates.set(`${accountId}|${r.amazonOrderId}`, new Date(r.shipmentDate))
      },
      async updateOrderShippedAt(rows) {
        s.op('updateShippedAt', rows.length)
        for (const r of rows) { const o = s.state.orders.get(r.id); if (o) o.shippedAt = new Date(r.shippedAt) }
      },
      async updateCursor(id, owner, patch) {
        s.op('tx.updateCursor')
        if (!s.patchCursor(id, owner, patch)) throw new LeaseLostError(id)
      },
      async deleteStaged(reportId) {
        s.op('deleteStaged')
        s.state.staged.delete(reportId)
      },
    }
  }
}

// ─── Fake Amazon ─────────────────────────────────────────────────────────────

export interface AmzItem { orderItemId: string; asin: string; sku: string; title: string; qty: number; priceCents: number | null; taxCents: number | null; split?: number; cancelled?: boolean }
export interface AmzOrder {
  orderId: string
  purchaseDate: Date
  lastUpdated: Date
  status: 'Pending' | 'Shipped' | 'Cancelled' | 'Shipping'
  channel: 'Amazon' | 'Merchant'
  salesChannel: string
  items: AmzItem[]
  /** Shipment dates per shipment (earliest is the order's ship date). */
  shipments: Date[]
}

export interface FakeAmazonOptions {
  clock: FakeClock
  kill?: KillSwitch
  withOrderItemId?: boolean
  gzip?: boolean
  cp1252?: boolean
  /** Simulated report generation time. */
  processingMs?: number
  /** Latency per API call. */
  callMs?: number
}

interface FakeReport { id: string; type: string; start: Date; end: Date; createdAt: number; status?: string }

export class FakeAmazon {
  orders: AmzOrder[] = []
  reports = new Map<string, FakeReport>()
  requests: { type: string; start: Date; end: Date; at: number }[] = []
  /** Forced statuses for the next reports of a type (consumed in order). */
  forcedStatus: { type: string; status: string }[] = []
  /** createReport failures to inject (e.g. missing role) by report type. */
  failCreate = new Map<string, string>()
  private tokens = 15
  private lastRefill: number
  private seq = 0

  constructor(private o: FakeAmazonOptions) { this.lastRefill = o.clock.now() }

  private call(label: string) {
    this.o.kill?.tick(label)
    this.o.clock.advance(this.o.callMs ?? 300)
  }

  api(): ReportsApi {
    return {
      createReport: async ({ reportType, dataStartTime, dataEndTime }) => {
        this.call('createReport')
        const fail = this.failCreate.get(reportType)
        if (fail) throw new Error(fail)
        const now = this.o.clock.now()
        // GetReports createReport quota: 0.0167/s (1 per 60s), burst 15.
        const refill = Math.floor((now - this.lastRefill) / 60_000)
        if (refill > 0) { this.tokens = Math.min(15, this.tokens + refill); this.lastRefill += refill * 60_000 }
        if (this.tokens <= 0) throw new Error('SP-API throttled (429) and retry budget exhausted before deadline')
        this.tokens--
        if (dataEndTime.getTime() > now - 2 * 60_000) throw new Error('SP-API error (400): dataEndTime must be at least 2 minutes in the past')
        if (dataEndTime.getTime() - dataStartTime.getTime() > 30 * 24 * 3_600_000) throw new Error('SP-API error (400): range > 30 days')
        const id = `R${++this.seq}`
        const forced = this.forcedStatus.findIndex(f => f.type === reportType)
        const status = forced >= 0 ? this.forcedStatus.splice(forced, 1)[0].status : undefined
        this.reports.set(id, { id, type: reportType, start: dataStartTime, end: dataEndTime, createdAt: now, status })
        this.requests.push({ type: reportType, start: dataStartTime, end: dataEndTime, at: now })
        return id
      },
      getReport: async (reportId) => {
        this.call('getReport')
        const r = this.reports.get(reportId)!
        if (r.status) return { processingStatus: r.status }
        const done = this.o.clock.now() - r.createdAt >= (this.o.processingMs ?? 90_000)
        return done ? { processingStatus: 'DONE', reportDocumentId: `doc-${r.id}` } : { processingStatus: 'IN_PROGRESS' }
      },
      getReportDocument: async (docId) => {
        this.call('getReportDocument')
        return { url: `mem://${docId.replace('doc-', '')}`, compressionAlgorithm: this.o.gzip ? 'GZIP' : undefined }
      },
      download: async (url) => {
        this.call('download')
        const r = this.reports.get(url.replace('mem://', ''))!
        const text = r.type.includes('SHIPMENTS') ? this.shipmentsTsv(r.start, r.end) : this.ordersTsv(r.start, r.end)
        let buf = this.o.cp1252 ? Buffer.from(text, 'latin1') : Buffer.from(text, 'utf-8')
        if (this.o.gzip) buf = gzipSync(buf)
        this.o.clock.advance(buf.length / 50_000) // ~50MB/s
        return buf
      },
    }
  }

  ordersTsv(start: Date, end: Date): string {
    const cols = ['amazon-order-id', 'merchant-order-id', ...(this.o.withOrderItemId ? ['order-item-id'] : []), 'purchase-date',
      'last-updated-date', 'order-status', 'fulfillment-channel', 'sales-channel', 'ship-service-level', 'product-name', 'sku',
      'asin', 'item-status', 'quantity', 'currency', 'item-price', 'item-tax', 'shipping-price', 'shipping-tax',
      'item-promotion-discount', 'ship-promotion-discount', 'ship-city', 'ship-state', 'ship-postal-code', 'ship-country']
    const lines = [cols.join('\t')]
    for (const o of this.orders) {
      if (o.lastUpdated < start || o.lastUpdated > end) continue
      for (const it of o.items) {
        const parts = it.split ?? 1
        for (let p = 0; p < parts; p++) {
          const qty = Math.floor(it.qty / parts) + (p < it.qty % parts ? 1 : 0)
          const share = (c: number | null) => (c == null ? '' : ((Math.floor(c / parts) + (p === 0 ? c % parts : 0)) / 100).toFixed(2))
          const pending = o.status === 'Pending'
          const v: Record<string, string> = {
            'amazon-order-id': o.orderId, 'merchant-order-id': '', 'order-item-id': it.orderItemId,
            'purchase-date': o.purchaseDate.toISOString().replace('.000Z', '+00:00'),
            'last-updated-date': o.lastUpdated.toISOString().replace('.000Z', '+00:00'),
            'order-status': o.status, 'fulfillment-channel': o.channel, 'sales-channel': o.salesChannel,
            'ship-service-level': 'Expedited', 'product-name': it.title, sku: it.sku, asin: it.asin,
            'item-status': it.cancelled ? 'Cancelled' : o.status === 'Shipped' ? 'Shipped' : 'Unshipped',
            quantity: String(it.cancelled ? 0 : qty), currency: 'USD',
            'item-price': pending || it.cancelled ? '' : share(it.priceCents),
            'item-tax': pending || it.cancelled ? '' : share(it.taxCents),
            'shipping-price': pending || it.cancelled ? '' : '0.00', 'shipping-tax': pending || it.cancelled ? '' : '0.00',
            'item-promotion-discount': '', 'ship-promotion-discount': '',
            'ship-city': 'TAMPA', 'ship-state': 'FL', 'ship-postal-code': '33601', 'ship-country': 'US',
          }
          lines.push(cols.map(c => v[c] ?? '').join('\t'))
        }
      }
    }
    return lines.join('\r\n') + '\r\n'
  }

  shipmentsTsv(start: Date, end: Date): string {
    const cols = ['amazon-order-id', 'merchant-order-id', 'shipment-id', 'shipment-item-id', 'amazon-order-item-id',
      'purchase-date', 'shipment-date', 'reporting-date', 'sku', 'quantity-shipped', 'fulfillment-channel', 'sales-channel']
    const lines = [cols.join('\t')]
    for (const o of this.orders) {
      if (o.channel !== 'Amazon') continue
      o.shipments.forEach((d, i) => {
        if (d < start || d > end) return
        const v: Record<string, string> = {
          'amazon-order-id': o.orderId, 'shipment-id': `S${i}`, 'shipment-item-id': `SI${i}`,
          'amazon-order-item-id': o.items[0]?.orderItemId ?? '', 'purchase-date': o.purchaseDate.toISOString(),
          'shipment-date': d.toISOString().replace('.000Z', '+00:00'), 'reporting-date': d.toISOString(),
          sku: o.items[0]?.sku ?? '', 'quantity-shipped': '1', 'fulfillment-channel': 'AFN', 'sales-channel': o.salesChannel,
        }
        lines.push(cols.map(c => v[c] ?? '').join('\t'))
      })
    }
    return lines.join('\n') + '\n'
  }
}

/** Deterministic pseudo-random generator for building test worlds. */
export function rng(seed: number) {
  let x = seed >>> 0
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32 }
}
