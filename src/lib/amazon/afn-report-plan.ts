/**
 * Pure merge rules for FBA report ingestion: given the report rows for a batch
 * of orders and what is already in the DB, decide exactly what to insert and
 * update. No I/O here — the Prisma store and the in-memory test store both run
 * the same plan, so every data-integrity rule below is covered by unit tests.
 *
 * Rules (see docs in afn-report-sync.ts):
 *  - Items keyed on (orderId, orderItemId) when the report carries order-item-id;
 *    otherwise grouped by ASIN and matched to existing items by ASIN. A synthetic
 *    id `RPT:<asin>:1` is used only when no existing item matches. A later report
 *    WITH real ids adopts the real id onto the RPT row instead of adding a row.
 *  - Split rows that share an item key are SUMMED (quantity and money).
 *  - Existing items are never deleted; sellerSku on existing items is never
 *    written (users edit it); title / ship-to fields only fill nulls.
 *  - A blank price never nulls out an existing price or order total.
 *  - workflowStatus only advances from PENDING (app-owned states are kept).
 *  - shippedAt: a real shipment date (afn_shipment_dates) always wins; otherwise
 *    a Shipped order with no shippedAt gets purchaseDate as a provisional value.
 *    lastUpdateDate is never used as a ship date.
 */
import type { AfnOrderRow } from './afn-report-parse'

export type WorkflowStatus = 'PENDING' | 'PROCESSING' | 'AWAITING_VERIFICATION' | 'SHIPPED' | 'CANCELLED'

/** Money is integer cents throughout the planner. */
export interface ItemValues {
  orderItemId: string
  asin: string | null
  sellerSku: string | null
  title: string | null
  quantityOrdered: number
  quantityShipped: number
  itemPrice: number | null
  itemTax: number | null
  shippingPrice: number | null
}

export interface ExistingItem extends ItemValues { id: string }

export interface OrderValues {
  orderStatus: string
  workflowStatus: WorkflowStatus
  lastUpdateDate: Date
  orderTotal: number | null
  currency: string | null
  shipmentServiceLevel: string | null
  shippedAt: Date | null
  shipToCity: string | null
  shipToState: string | null
  shipToPostal: string | null
  shipToCountry: string | null
}

export interface ExistingOrder extends OrderValues {
  id: string
  amazonOrderId: string
  fulfillmentChannel: string | null
  purchaseDate: Date
  items: ExistingItem[]
}

export interface NewOrderPlan { amazonOrderId: string; purchaseDate: Date; values: OrderValues; items: ItemValues[] }
export interface OrderUpdatePlan { id: string; amazonOrderId: string; values: OrderValues }
export interface ItemInsertPlan { orderId: string; values: ItemValues }
/** Item update: sellerSku and asin are deliberately not part of the update. */
export type ItemUpdateValues = Omit<ItemValues, 'sellerSku' | 'asin'>
export interface ItemUpdatePlan { id: string; orderId: string; values: ItemUpdateValues }

export interface OrderBatchPlan {
  newOrders: NewOrderPlan[]
  orderUpdates: OrderUpdatePlan[]
  itemInserts: ItemInsertPlan[]
  itemUpdates: ItemUpdatePlan[]
  skipped: { orderId: string; reason: string }[]
  ambiguousItems: number
}

export interface OrderGroup { orderId: string; rows: AfnOrderRow[] }

/** A report row older than what we already hold by more than this is "older". */
const STALE_TOLERANCE_MS = 60_000

/** Progress order of Amazon order statuses; an older report may not move an order backwards. */
function statusRank(s: string): number {
  switch (s) {
    case 'Pending': return 0
    case 'Unshipped': return 1
    case 'PartiallyShipped':
    case 'Shipping': return 2
    case 'Shipped':
    case 'Canceled': return 3
    default: return 0
  }
}

const isCancelledItem = (r: AfnOrderRow) => !!r.itemStatus && /^cancel/i.test(r.itemStatus)

interface Agg {
  key: string
  allCancelled: boolean
  orderItemId: string | null
  asin: string | null
  sku: string | null
  title: string | null
  quantity: number
  quantityShipped: number
  itemPrice: number | null
  itemTax: number | null
  shippingPrice: number | null
}

/** Sum a money column over live rows; any blank → null ("unknown, keep existing"). */
function sumMoney(live: AfnOrderRow[], pick: (r: AfnOrderRow) => number | null, allCancelled: boolean): number | null {
  if (allCancelled) return 0
  let total = 0
  for (const r of live) {
    const v = pick(r)
    if (v == null) return null
    total += v
  }
  return total
}

function aggregate(key: string, rows: AfnOrderRow[], orderShipped: boolean): Agg {
  const live = rows.filter(r => !isCancelledItem(r))
  const allCancelled = live.length === 0
  const first = <T>(f: (r: AfnOrderRow) => T | null) => rows.map(f).find(v => v != null) ?? null
  return {
    key,
    allCancelled,
    orderItemId: first(r => r.orderItemId),
    asin: first(r => r.asin),
    sku: first(r => r.sku),
    title: first(r => r.title),
    // Cancelled item lines contribute no units (GetOrderItems reports 0 for them).
    quantity: live.reduce((s, r) => s + r.quantity, 0),
    quantityShipped: live
      .filter(r => (r.itemStatus ? /^shipped$/i.test(r.itemStatus) : orderShipped))
      .reduce((s, r) => s + r.quantity, 0),
    itemPrice: sumMoney(live, r => r.itemPrice, allCancelled),
    itemTax: sumMoney(live, r => r.itemTax, allCancelled),
    shippingPrice: sumMoney(live, r => r.shippingPrice, allCancelled),
  }
}

function groupBy(rows: AfnOrderRow[], keyOf: (r: AfnOrderRow) => string): Map<string, AfnOrderRow[]> {
  const m = new Map<string, AfnOrderRow[]>()
  for (const r of rows) {
    const k = keyOf(r)
    const list = m.get(k)
    if (list) list.push(r)
    else m.set(k, [r])
  }
  return m
}

/** ASIN-mode item key: ASIN, else SKU, else the line. */
function asinKey(r: AfnOrderRow): string {
  return r.asin ? r.asin : r.sku ? `sku-${r.sku}` : `line-${r.line}`
}

export function syntheticItemId(key: string): string {
  return `RPT:${key}:1`
}

const isSynthetic = (orderItemId: string) => orderItemId.startsWith('RPT:')

function existingKey(it: ExistingItem): string | null {
  return it.asin ? it.asin : it.sellerSku ? `sku-${it.sellerSku}` : null
}

/** Order total (cents): items + shipping + gift wrap + taxes − promotions. Null if any live price is blank. */
function orderTotalOf(rows: AfnOrderRow[]): number | null {
  const live = rows.filter(r => !isCancelledItem(r))
  if (live.length === 0) return null
  let total = 0
  for (const r of live) {
    if (r.itemPrice == null) return null
    total += r.itemPrice + (r.shippingPrice ?? 0) + (r.giftWrapPrice ?? 0)
      + (r.itemTax ?? 0) + (r.shippingTax ?? 0) + (r.giftWrapTax ?? 0)
      - Math.abs(r.itemPromo ?? 0) - Math.abs(r.shipPromo ?? 0)
  }
  return total
}

function newWorkflow(status: string): WorkflowStatus {
  if (status === 'Shipped') return 'SHIPPED'
  if (status === 'Canceled') return 'CANCELLED'
  return 'PENDING'
}

function sameDate(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null)
}

function orderValuesEqual(a: OrderValues, b: OrderValues): boolean {
  return a.orderStatus === b.orderStatus && a.workflowStatus === b.workflowStatus
    && sameDate(a.lastUpdateDate, b.lastUpdateDate) && a.orderTotal === b.orderTotal
    && a.currency === b.currency && a.shipmentServiceLevel === b.shipmentServiceLevel
    && sameDate(a.shippedAt, b.shippedAt) && a.shipToCity === b.shipToCity
    && a.shipToState === b.shipToState && a.shipToPostal === b.shipToPostal
    && a.shipToCountry === b.shipToCountry
}

function itemValuesEqual(a: ItemUpdateValues, b: ItemUpdateValues): boolean {
  return a.orderItemId === b.orderItemId && a.title === b.title
    && a.quantityOrdered === b.quantityOrdered && a.quantityShipped === b.quantityShipped
    && a.itemPrice === b.itemPrice && a.itemTax === b.itemTax && a.shippingPrice === b.shippingPrice
}

function newItemFromAgg(a: Agg, orderItemId: string): ItemValues {
  // A line that is entirely cancelled is stored with qty 0 and NO price, so the
  // FBA Sales report skips it (it ignores items with a null price). An EXISTING
  // item that becomes fully cancelled gets 0 instead (mergedItem) so revenue it
  // previously carried is removed.
  return {
    orderItemId,
    asin: a.asin,
    sellerSku: a.sku,
    title: a.title,
    quantityOrdered: a.quantity,
    quantityShipped: a.quantityShipped,
    itemPrice: a.allCancelled ? null : a.itemPrice,
    itemTax: a.allCancelled ? null : a.itemTax,
    shippingPrice: a.allCancelled ? null : a.shippingPrice,
  }
}

function mergedItem(ex: ExistingItem, a: Agg, orderItemId: string): ItemUpdateValues {
  // Fully cancelled line: remove revenue it carried (→ 0) but leave an unpriced
  // row unpriced (null stays null) so re-reads are idempotent.
  const money = (report: number | null, existing: number | null) =>
    a.allCancelled ? (existing == null ? null : 0) : (report ?? existing)
  return {
    orderItemId,
    title: ex.title ?? a.title,
    quantityOrdered: a.quantity,
    quantityShipped: a.quantityShipped,
    itemPrice: money(a.itemPrice, ex.itemPrice),
    itemTax: money(a.itemTax, ex.itemTax),
    shippingPrice: money(a.shippingPrice, ex.shippingPrice),
  }
}

function itemUpdateOf(ex: ExistingItem): ItemUpdateValues {
  return {
    orderItemId: ex.orderItemId, title: ex.title, quantityOrdered: ex.quantityOrdered,
    quantityShipped: ex.quantityShipped, itemPrice: ex.itemPrice, itemTax: ex.itemTax,
    shippingPrice: ex.shippingPrice,
  }
}

/**
 * Plan the items for one order. Returns inserts (values only) and updates for
 * existing items; never deletes.
 */
function planItems(
  rows: AfnOrderRow[],
  existingItems: ExistingItem[],
  orderShipped: boolean,
): { inserts: ItemValues[]; updates: { id: string; values: ItemUpdateValues }[]; ambiguous: number } {
  const inserts: ItemValues[] = []
  const updates: { id: string; values: ItemUpdateValues }[] = []
  let ambiguous = 0
  const pushUpdate = (ex: ExistingItem, values: ItemUpdateValues) => {
    if (!itemValuesEqual(values, itemUpdateOf(ex))) updates.push({ id: ex.id, values })
  }

  const idMode = rows.length > 0 && rows.every(r => !!r.orderItemId)
  if (idMode) {
    const byId = new Map(existingItems.map(it => [it.orderItemId, it]))
    const usedRpt = new Set<string>()
    const matchedKeys = new Set<string>()
    for (const [id, groupRows] of Array.from(groupBy(rows, r => r.orderItemId!).entries())) {
      const a = aggregate(id, groupRows, orderShipped)
      const k = a.asin ?? (a.sku ? `sku-${a.sku}` : null)
      const exact = byId.get(id)
      if (exact) {
        if (k) matchedKeys.add(k)
        pushUpdate(exact, mergedItem(exact, a, id))
        continue
      }
      // Adopt the real id onto a report-created (RPT:) row for the same ASIN.
      const rpt = existingItems.find(it =>
        isSynthetic(it.orderItemId) && !usedRpt.has(it.id) && k != null && existingKey(it) === k)
      if (rpt) {
        usedRpt.add(rpt.id)
        if (k) matchedKeys.add(k)
        pushUpdate(rpt, mergedItem(rpt, a, id))
        continue
      }
      inserts.push(newItemFromAgg(a, id))
      if (k) matchedKeys.add(k)
    }
    // An RPT row whose ASIN is now covered by real-id rows would double count:
    // neutralise it (never delete — reservations / RMA items may reference it).
    for (const it of existingItems) {
      const k = existingKey(it)
      if (isSynthetic(it.orderItemId) && !usedRpt.has(it.id) && k && matchedKeys.has(k)) {
        pushUpdate(it, { ...itemUpdateOf(it), quantityOrdered: 0, quantityShipped: 0, itemPrice: 0, itemTax: 0, shippingPrice: 0 })
      }
    }
    return { inserts, updates, ambiguous }
  }

  // ASIN mode: the report holds every row of the order, so per-ASIN sums are
  // the full quantity for that ASIN.
  for (const [key, groupRows] of Array.from(groupBy(rows, asinKey).entries())) {
    const a = aggregate(key, groupRows, orderShipped)
    const candidates = existingItems.filter(it => existingKey(it) === key)
    if (candidates.length === 1) {
      pushUpdate(candidates[0], mergedItem(candidates[0], a, candidates[0].orderItemId))
    } else if (candidates.length === 0) {
      inserts.push(newItemFromAgg(a, syntheticItemId(key)))
    } else {
      // Several existing rows share this ASIN (real ids from GetOrderItems) and
      // the report can't tell them apart: leave them untouched.
      ambiguous++
    }
  }
  return { inserts, updates, ambiguous }
}

export function planOrderBatch(input: {
  groups: OrderGroup[]
  existing: Map<string, ExistingOrder>
  shipDates: Map<string, Date>
}): OrderBatchPlan {
  const plan: OrderBatchPlan = { newOrders: [], orderUpdates: [], itemInserts: [], itemUpdates: [], skipped: [], ambiguousItems: 0 }

  for (const g of input.groups) {
    if (g.rows.length === 0) continue
    // Order-level fields come from the most recently updated row.
    const head = g.rows.reduce((best, r) =>
      (r.lastUpdated ?? '') > (best.lastUpdated ?? '') ? r : best, g.rows[0])
    const status = head.orderStatus
    const reportUpdated = head.lastUpdated ? new Date(head.lastUpdated) : null
    const authShip = input.shipDates.get(g.orderId) ?? null
    const ex = input.existing.get(g.orderId)

    if (!ex) {
      const purchaseDate = head.purchaseDate ? new Date(head.purchaseDate) : null
      if (!purchaseDate || !reportUpdated) { plan.skipped.push({ orderId: g.orderId, reason: 'missing purchase/last-updated date' }); continue }
      const { inserts, ambiguous } = planItems(g.rows, [], status === 'Shipped')
      plan.ambiguousItems += ambiguous
      plan.newOrders.push({
        amazonOrderId: g.orderId,
        purchaseDate,
        values: {
          orderStatus: status,
          workflowStatus: newWorkflow(status),
          lastUpdateDate: reportUpdated,
          orderTotal: status === 'Canceled' ? null : orderTotalOf(g.rows),
          currency: head.currency ?? 'USD',
          shipmentServiceLevel: head.shipServiceLevel,
          shippedAt: authShip ?? (status === 'Shipped' ? purchaseDate : null),
          shipToCity: head.shipCity,
          shipToState: head.shipState,
          shipToPostal: head.shipPostal,
          shipToCountry: head.shipCountry,
        },
        items: inserts,
      })
      continue
    }

    if (ex.fulfillmentChannel && ex.fulfillmentChannel !== 'AFN') {
      plan.skipped.push({ orderId: g.orderId, reason: `existing order is ${ex.fulfillmentChannel}` })
      continue
    }
    // If this row is older than what we hold AND would move the order backwards
    // (e.g. Shipped → Pending), keep our status. Forward moves always apply, so
    // a small clock difference between the report and the Orders API can never
    // block Pending → Shipped. Items, prices and ship dates still merge.
    const older = !!reportUpdated && reportUpdated.getTime() < ex.lastUpdateDate.getTime() - STALE_TOLERANCE_MS
    const regress = older && statusRank(status) < statusRank(ex.orderStatus)
    if (regress) plan.skipped.push({ orderId: g.orderId, reason: `older report row (${status}) ignored for status; DB has ${ex.orderStatus}` })
    const effStatus = regress ? ex.orderStatus : status

    let workflow = ex.workflowStatus
    if (workflow === 'PENDING' && effStatus === 'Shipped') workflow = 'SHIPPED'
    else if (workflow === 'PENDING' && effStatus === 'Canceled') workflow = 'CANCELLED'

    let shippedAt = ex.shippedAt
    if (authShip) shippedAt = authShip
    else if (effStatus === 'Shipped' && shippedAt == null) shippedAt = ex.purchaseDate

    const reportTotal = status === 'Canceled' || regress ? null : orderTotalOf(g.rows)
    const values: OrderValues = {
      orderStatus: effStatus,
      workflowStatus: workflow,
      lastUpdateDate: reportUpdated && reportUpdated > ex.lastUpdateDate ? reportUpdated : ex.lastUpdateDate,
      orderTotal: reportTotal ?? ex.orderTotal,
      currency: ex.currency ?? head.currency,
      shipmentServiceLevel: ex.shipmentServiceLevel ?? head.shipServiceLevel,
      shippedAt,
      shipToCity: ex.shipToCity ?? head.shipCity,
      shipToState: ex.shipToState ?? head.shipState,
      shipToPostal: ex.shipToPostal ?? head.shipPostal,
      shipToCountry: ex.shipToCountry ?? head.shipCountry,
    }
    if (!orderValuesEqual(values, pickValues(ex))) {
      plan.orderUpdates.push({ id: ex.id, amazonOrderId: ex.amazonOrderId, values })
    }

    const items = planItems(g.rows, ex.items, effStatus === 'Shipped')
    plan.ambiguousItems += items.ambiguous
    for (const v of items.inserts) plan.itemInserts.push({ orderId: ex.id, values: v })
    for (const u of items.updates) plan.itemUpdates.push({ id: u.id, orderId: ex.id, values: u.values })
  }
  return plan
}

function pickValues(o: OrderValues): OrderValues {
  return {
    orderStatus: o.orderStatus, workflowStatus: o.workflowStatus, lastUpdateDate: o.lastUpdateDate,
    orderTotal: o.orderTotal, currency: o.currency, shipmentServiceLevel: o.shipmentServiceLevel,
    shippedAt: o.shippedAt, shipToCity: o.shipToCity, shipToState: o.shipToState,
    shipToPostal: o.shipToPostal, shipToCountry: o.shipToCountry,
  }
}

/** Shipments stream: given new earliest dates and what's stored, decide writes. */
export function planShipmentBatch(input: {
  rows: { orderId: string; shipmentDate: string }[]
  existingDates: Map<string, Date>
  orders: { id: string; amazonOrderId: string; shippedAt: Date | null }[]
}): {
  newDates: { amazonOrderId: string; shipmentDate: Date }[]
  changedDates: { amazonOrderId: string; shipmentDate: Date }[]
  orderShippedAt: { id: string; shippedAt: Date }[]
} {
  const newDates: { amazonOrderId: string; shipmentDate: Date }[] = []
  const changedDates: { amazonOrderId: string; shipmentDate: Date }[] = []
  const finalDates = new Map<string, Date>()
  for (const r of input.rows) {
    const d = new Date(r.shipmentDate)
    const prevFinal = finalDates.get(r.orderId)
    const prevStored = input.existingDates.get(r.orderId)
    const best = [d, prevFinal, prevStored].filter((x): x is Date => !!x)
      .reduce((a, b) => (b.getTime() < a.getTime() ? b : a))
    finalDates.set(r.orderId, best)
  }
  for (const [orderId, d] of Array.from(finalDates.entries())) {
    const stored = input.existingDates.get(orderId)
    if (!stored) newDates.push({ amazonOrderId: orderId, shipmentDate: d })
    else if (stored.getTime() !== d.getTime()) changedDates.push({ amazonOrderId: orderId, shipmentDate: d })
  }
  const orderShippedAt: { id: string; shippedAt: Date }[] = []
  for (const o of input.orders) {
    const d = finalDates.get(o.amazonOrderId)
    if (d && !sameDate(o.shippedAt, d)) orderShippedAt.push({ id: o.id, shippedAt: d })
  }
  return { newDates, changedDates, orderShippedAt }
}
