/**
 * Unit tests for FBA report parsing and the pure merge planner
 * (src/lib/amazon/afn-report-parse.ts, afn-report-plan.ts).
 */
import { gzipSync } from 'zlib'
import {
  decodeReportDocument, layoutForStaging, parseAllOrdersReport, parseShipmentsReport, type AfnOrderRow,
} from '@/lib/amazon/afn-report-parse'
import {
  planOrderBatch, planShipmentBatch, syntheticItemId, type ExistingItem, type ExistingOrder,
} from '@/lib/amazon/afn-report-plan'

// ─── helpers ────────────────────────────────────────────────────────────────

function row(over: Partial<AfnOrderRow> = {}): AfnOrderRow {
  return {
    orderId: '111-0000001-0000001', line: 0, orderItemId: null,
    purchaseDate: '2026-12-03T15:00:00.000Z', lastUpdated: '2026-12-05T10:00:00.000Z',
    orderStatus: 'Shipped', shipServiceLevel: 'Expedited', title: 'iPhone 13 128GB', sku: 'SKU-A', asin: 'B0AAAA',
    itemStatus: 'Shipped', quantity: 1, currency: 'USD', itemPrice: 30000, itemTax: 2100, shippingPrice: 0,
    shippingTax: 0, giftWrapPrice: null, giftWrapTax: null, itemPromo: null, shipPromo: null,
    shipCity: 'TAMPA', shipState: 'FL', shipPostal: '33601', shipCountry: 'US',
    ...over,
  }
}

function existingOrder(over: Partial<ExistingOrder> = {}, items: Partial<ExistingItem>[] = []): ExistingOrder {
  return {
    id: 'ord1', amazonOrderId: '111-0000001-0000001', fulfillmentChannel: 'AFN', orderStatus: 'Pending',
    workflowStatus: 'PENDING', purchaseDate: new Date('2026-12-03T15:00:00Z'), lastUpdateDate: new Date('2026-12-03T16:00:00Z'),
    orderTotal: null, currency: 'USD', shipmentServiceLevel: 'Expedited', shippedAt: null,
    shipToCity: null, shipToState: null, shipToPostal: null, shipToCountry: null,
    items: items.map((it, i) => ({
      id: `it${i + 1}`, orderItemId: `1000${i + 1}`, asin: 'B0AAAA', sellerSku: 'SKU-A', title: 'iPhone 13 128GB',
      quantityOrdered: 1, quantityShipped: 0, itemPrice: null, itemTax: null, shippingPrice: null, ...it,
    })),
    ...over,
  }
}

const plan1 = (rows: AfnOrderRow[], ex?: ExistingOrder, shipDates = new Map<string, Date>()) =>
  planOrderBatch({ groups: [{ orderId: rows[0].orderId, rows }], existing: new Map(ex ? [[ex.amazonOrderId, ex]] : []), shipDates })

/** Apply a plan to an ExistingOrder (what the store would do) to test re-runs. */
function applyToExisting(ex: ExistingOrder | undefined, p: ReturnType<typeof plan1>): ExistingOrder {
  let o: ExistingOrder
  if (p.newOrders.length) {
    const n = p.newOrders[0]
    o = { id: 'ordNew', amazonOrderId: n.amazonOrderId, fulfillmentChannel: 'AFN', purchaseDate: n.purchaseDate, ...n.values, items: [] }
    n.items.forEach((v, i) => o.items.push({ ...v, id: `new${i}` }))
  } else {
    o = structuredClone(ex!)
  }
  for (const u of p.orderUpdates) Object.assign(o, u.values)
  p.itemInserts.forEach((ins, i) => o.items.push({ ...ins.values, id: `ins${i}` }))
  for (const u of p.itemUpdates) Object.assign(o.items.find(it => it.id === u.id)!, u.values)
  return o
}

// ─── parsing ────────────────────────────────────────────────────────────────

describe('report parsing', () => {
  const header = ['amazon-order-id', 'purchase-date', 'last-updated-date', 'order-status', 'fulfillment-channel', 'sales-channel',
    'product-name', 'sku', 'asin', 'item-status', 'quantity', 'currency', 'item-price', 'item-tax', 'shipping-price']
  const line = (v: string[]) => v.join('\t')

  it('parses by header name (any column order), keeps only AFN rows sold on Amazon, normalizes Cancelled', () => {
    const reordered = [...header].reverse()
    const mk = (vals: Record<string, string>) => line(reordered.map(h => vals[h] ?? ''))
    const base = { 'purchase-date': '2026-12-03T10:00:00+00:00', 'last-updated-date': '2026-12-04T10:00:00+00:00', 'order-status': 'Shipped', 'sales-channel': 'Amazon.com', asin: 'B01', sku: 'S1', quantity: '2', 'item-price': '1,234.50' }
    const text = [line(reordered),
      mk({ ...base, 'amazon-order-id': 'A1', 'fulfillment-channel': 'Amazon' }),
      mk({ ...base, 'amazon-order-id': 'M1', 'fulfillment-channel': 'Merchant' }),
      mk({ ...base, 'amazon-order-id': 'N1', 'fulfillment-channel': 'Amazon', 'sales-channel': 'Non-Amazon' }),
      mk({ ...base, 'amazon-order-id': 'C1', 'fulfillment-channel': 'Amazon', 'order-status': 'Cancelled', 'item-price': '' }),
    ].join('\r\n')
    const { rows, stats } = parseAllOrdersReport(text)
    expect(rows.map(r => r.orderId)).toEqual(['A1', 'C1'])
    expect(stats).toMatchObject({ kept: 2, skippedMfn: 1, skippedNonAmazon: 1 })
    expect(rows[0]).toMatchObject({ quantity: 2, itemPrice: 123450, orderItemId: null, purchaseDate: '2026-12-03T10:00:00.000Z' })
    expect(rows[1]).toMatchObject({ orderStatus: 'Canceled', itemPrice: null })
  })

  it('reads order-item-id when the column exists', () => {
    const h = [...header, 'order-item-id']
    const text = [line(h), line(['A1', '2026-12-03T10:00:00Z', '2026-12-04T10:00:00Z', 'Shipped', 'Amazon', 'Amazon.com', 'T', 'S', 'B01', 'Shipped', '1', 'USD', '10.00', '', '', '55501'])].join('\n')
    expect(parseAllOrdersReport(text).rows[0].orderItemId).toBe('55501')
  })

  it('fails loudly when a required column is missing', () => {
    expect(() => parseAllOrdersReport(['amazon-order-id\tsku', 'A1\tS'].join('\n'))).toThrow(/required column/)
  })

  it('decodes gzip and falls back to cp1252 for non-UTF-8 documents', () => {
    const cp1252 = Buffer.from([0x41, 0x92, 0x73, 0x20, 0xe9]) // A’s é in windows-1252
    expect(decodeReportDocument(cp1252)).toBe('A’s é')
    expect(decodeReportDocument(gzipSync(cp1252), 'GZIP')).toBe('A’s é')
    expect(decodeReportDocument(gzipSync(Buffer.from('﻿hello ✓', 'utf-8')))).toBe('hello ✓') // magic-byte detection + BOM
  })

  it('shipments report: earliest shipment-date per order, skips Non-Amazon', () => {
    const text = ['amazon-order-id\tshipment-date\tsales-channel\tfulfillment-channel',
      'A1\t2026-12-05T10:00:00+00:00\tAmazon.com\tAFN',
      'A1\t2026-12-04T09:00:00+00:00\tAmazon.com\tAFN',
      'N1\t2026-12-04T09:00:00+00:00\tNon-Amazon\tAFN'].join('\n')
    expect(parseShipmentsReport(text).rows).toEqual([{ orderId: 'A1', shipmentDate: '2026-12-04T09:00:00.000Z' }])
  })

  it('staging layout keeps each order in one group, deterministically', () => {
    const rows = [row({ orderId: 'B', line: 0 }), row({ orderId: 'A', line: 1 }), row({ orderId: 'B', line: 2 })]
    const a = layoutForStaging(rows, r => r.line)
    expect(a.totalGroups).toBe(2)
    expect(a.staged.map(s => [s.orderId, s.groupNum, s.rowNum])).toEqual([['A', 0, 0], ['B', 1, 1], ['B', 1, 2]])
    expect(layoutForStaging([...rows].reverse(), r => r.line)).toEqual(a)
  })
})

// ─── item matching ──────────────────────────────────────────────────────────

describe('item matching WITH order-item-id', () => {
  it('updates the rows GetOrderItems created (same ids), filling prices; no new rows', () => {
    const ex = existingOrder({}, [{ orderItemId: '10001', quantityOrdered: 1 }])
    const p = plan1([row({ orderItemId: '10001' })], ex)
    expect(p.itemInserts).toHaveLength(0)
    expect(p.itemUpdates).toEqual([{ id: 'it1', orderId: 'ord1', values: expect.objectContaining({ orderItemId: '10001', itemPrice: 30000, quantityShipped: 1 }) }])
  })

  it('sums split rows that share one order-item-id instead of overwriting', () => {
    const p = plan1([
      row({ orderItemId: '10001', quantity: 1, itemPrice: 10000, line: 0 }),
      row({ orderItemId: '10001', quantity: 2, itemPrice: 20000, line: 1 }),
    ])
    expect(p.newOrders[0].items).toEqual([expect.objectContaining({ orderItemId: '10001', quantityOrdered: 3, itemPrice: 30000 })])
  })

  it('adopts the real id onto an existing RPT row (no second row), and re-running is a no-op', () => {
    const ex = existingOrder({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', shippedAt: new Date('2026-12-03T15:00:00Z') },
      [{ orderItemId: syntheticItemId('B0AAAA'), quantityOrdered: 2, itemPrice: 60000, itemTax: 4200, shippingPrice: 0, quantityShipped: 2 }])
    const rows = [row({ orderItemId: '10001', quantity: 2, itemPrice: 60000, itemTax: 4200 })]
    const p = plan1(rows, ex)
    expect(p.itemInserts).toHaveLength(0)
    expect(p.itemUpdates).toEqual([expect.objectContaining({ id: 'it1', values: expect.objectContaining({ orderItemId: '10001', quantityOrdered: 2 }) })])
    const after = applyToExisting(ex, p)
    expect(after.items).toHaveLength(1)
    const again = plan1(rows, after)
    expect(again.itemInserts).toHaveLength(0)
    expect(again.itemUpdates).toHaveLength(0)
    expect(again.orderUpdates).toHaveLength(0)
  })

  it('neutralises a leftover RPT row when a real-id row already covers that ASIN (no double count)', () => {
    const ex = existingOrder({}, [
      { orderItemId: '10001', quantityOrdered: 1 },
      { orderItemId: syntheticItemId('B0AAAA'), quantityOrdered: 1, itemPrice: 30000 },
    ])
    const after = applyToExisting(ex, plan1([row({ orderItemId: '10001' })], ex))
    const units = after.items.reduce((s, it) => s + it.quantityOrdered, 0)
    const revenue = after.items.reduce((s, it) => s + (it.itemPrice ?? 0), 0)
    expect(units).toBe(1)
    expect(revenue).toBe(30000)
    expect(after.items).toHaveLength(2) // never deleted
  })
})

describe('item matching WITHOUT order-item-id', () => {
  it('matches existing GetOrderItems rows by ASIN, sums split-shipment rows, and is idempotent', () => {
    const ex = existingOrder({}, [{ orderItemId: '10001', asin: 'B0AAAA', quantityOrdered: 3 }, { orderItemId: '10002', asin: 'B0BBBB', sellerSku: 'SKU-B' }])
    const rows = [
      row({ asin: 'B0AAAA', quantity: 2, itemPrice: 20000, itemTax: 1400, line: 0 }),
      row({ asin: 'B0AAAA', quantity: 1, itemPrice: 10000, itemTax: 700, line: 1 }),
      row({ asin: 'B0BBBB', sku: 'SKU-B', quantity: 1, itemPrice: 5000, itemTax: 350, line: 2 }),
    ]
    const p = plan1(rows, ex)
    expect(p.itemInserts).toHaveLength(0)
    const after = applyToExisting(ex, p)
    expect(after.items.map(it => [it.orderItemId, it.quantityOrdered, it.itemPrice])).toEqual([['10001', 3, 30000], ['10002', 1, 5000]])
    // Re-run: nothing changes, quantities are not doubled.
    const again = plan1(rows, after)
    expect([again.itemInserts.length, again.itemUpdates.length, again.orderUpdates.length]).toEqual([0, 0, 0])
  })

  it('creates deterministic RPT:<asin>:1 rows for new orders; re-run never duplicates', () => {
    const rows = [row({ asin: 'B0AAAA', quantity: 1, line: 0 }), row({ asin: 'B0AAAA', quantity: 1, line: 1 })]
    const p = plan1(rows)
    expect(p.newOrders[0].items).toEqual([expect.objectContaining({ orderItemId: 'RPT:B0AAAA:1', quantityOrdered: 2, itemPrice: 60000 })])
    const after = applyToExisting(undefined, p)
    const again = plan1(rows, after)
    expect([again.newOrders.length, again.itemInserts.length, again.itemUpdates.length]).toEqual([0, 0, 0])
  })

  it('leaves ambiguous items alone (two existing rows with the same ASIN)', () => {
    const ex = existingOrder({}, [{ orderItemId: '10001' }, { orderItemId: '10002' }])
    const p = plan1([row({ quantity: 2, itemPrice: 60000 })], ex)
    expect(p.itemUpdates).toHaveLength(0)
    expect(p.itemInserts).toHaveLength(0)
    expect(p.ambiguousItems).toBe(1)
  })
})

describe('field ownership', () => {
  it('never nulls an existing price/total with a blank, never writes sellerSku, only fills ship-to nulls', () => {
    const ex = existingOrder({ orderTotal: 32100, shipToCity: 'USER CITY' },
      [{ orderItemId: '10001', sellerSku: 'USER-EDITED-SKU', itemPrice: 30000, itemTax: 2100, shippingPrice: 0, title: null }])
    const p = plan1([row({ orderStatus: 'Pending', itemStatus: 'Unshipped', itemPrice: null, itemTax: null, shippingPrice: null, shipCity: null })], ex)
    const after = applyToExisting(ex, p)
    expect(after.orderTotal).toBe(32100)
    expect(after.shipToCity).toBe('USER CITY')
    expect(after.items[0]).toMatchObject({ itemPrice: 30000, itemTax: 2100, sellerSku: 'USER-EDITED-SKU', title: 'iPhone 13 128GB' })
    for (const u of p.itemUpdates) expect(u.values).not.toHaveProperty('sellerSku')
  })

  it('workflow only advances from PENDING; app-owned states are kept', () => {
    expect(plan1([row()], existingOrder({ workflowStatus: 'PENDING' })).orderUpdates[0].values.workflowStatus).toBe('SHIPPED')
    const proc = plan1([row()], existingOrder({ workflowStatus: 'PROCESSING' }))
    expect(proc.orderUpdates[0].values.workflowStatus).toBe('PROCESSING')
    expect(plan1([row({ orderStatus: 'Canceled', itemPrice: null })], existingOrder()).orderUpdates[0].values).toMatchObject({ workflowStatus: 'CANCELLED', orderStatus: 'Canceled' })
    expect(plan1([row({ orderStatus: 'Canceled', itemPrice: null })]).newOrders[0].values.workflowStatus).toBe('CANCELLED')
  })

  it('skips existing MFN orders', () => {
    expect(plan1([row()], existingOrder({ fulfillmentChannel: 'MFN' })).skipped[0].reason).toMatch(/MFN/)
  })

  it('an older report row cannot move an order backwards, but forward moves always apply', () => {
    const newer = new Date('2026-12-10T00:00:00Z')
    const back = plan1([row({ orderStatus: 'Pending', itemStatus: 'Unshipped', itemPrice: null })],
      existingOrder({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', lastUpdateDate: newer, shippedAt: new Date('2026-12-04T00:00:00Z') }))
    // Status/workflow/lastUpdateDate are kept (only null ship-to fields get filled).
    for (const u of back.orderUpdates) expect(u.values).toMatchObject({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', lastUpdateDate: newer })
    expect(back.skipped[0].reason).toMatch(/older report row/)
    // Report timestamp slightly behind the DB's (clock difference) but status moves forward → applied.
    const fwd = plan1([row({ lastUpdated: '2026-12-09T00:00:00.000Z' })], existingOrder({ lastUpdateDate: newer }))
    expect(fwd.orderUpdates[0].values).toMatchObject({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', lastUpdateDate: newer })
  })

  it('a fully cancelled item line contributes 0 units and 0 revenue', () => {
    const p = plan1([row({ itemStatus: 'Cancelled', quantity: 0, itemPrice: null, asin: 'B0CANC', line: 1 }), row({ line: 0 })])
    const items = p.newOrders[0].items
    expect(items.find(i => i.asin === 'B0CANC')).toMatchObject({ quantityOrdered: 0, itemPrice: null }) // skipped by the sales report
    expect(p.newOrders[0].values.orderTotal).toBe(32100)
    // An existing priced item that becomes fully cancelled is zeroed (its revenue removed).
    const ex = existingOrder({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED' }, [{ orderItemId: '1', asin: 'B0CANC', quantityOrdered: 1, itemPrice: 9900 }])
    const after = applyToExisting(ex, plan1([row({ itemStatus: 'Cancelled', quantity: 0, itemPrice: null, asin: 'B0CANC' })], ex))
    expect(after.items[0]).toMatchObject({ quantityOrdered: 0, itemPrice: 0 })
  })
})

describe('shippedAt', () => {
  const purchase = new Date('2026-12-03T15:00:00Z')
  it('new Shipped order without a known shipment date → provisional purchaseDate (never last-updated)', () => {
    expect(plan1([row()]).newOrders[0].values.shippedAt).toEqual(purchase)
    expect(plan1([row({ orderStatus: 'Pending' })]).newOrders[0].values.shippedAt).toBeNull()
  })

  it('an existing shippedAt is never overwritten by a provisional value', () => {
    const set = new Date('2026-12-04T01:02:03Z')
    const p = plan1([row({ lastUpdated: '2026-12-20T00:00:00.000Z' })], existingOrder({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', shippedAt: set }))
    expect(p.orderUpdates[0]?.values.shippedAt ?? set).toEqual(set)
  })

  it('a real shipment date always wins over a provisional one, from either side', () => {
    const real = new Date('2026-12-04T09:00:00Z')
    const p = plan1([row()], existingOrder({ orderStatus: 'Shipped', workflowStatus: 'SHIPPED', shippedAt: purchase }), new Map([[row().orderId, real]]))
    expect(p.orderUpdates[0].values.shippedAt).toEqual(real)
    const s = planShipmentBatch({ rows: [{ orderId: 'A', shipmentDate: real.toISOString() }], existingDates: new Map(), orders: [{ id: 'o', amazonOrderId: 'A', shippedAt: purchase }] })
    expect(s.orderShippedAt).toEqual([{ id: 'o', shippedAt: real }])
  })

  it('shipments: earliest date wins and re-runs are idempotent', () => {
    const early = new Date('2026-12-04T09:00:00Z')
    const later = '2026-12-06T09:00:00.000Z'
    const s = planShipmentBatch({ rows: [{ orderId: 'A', shipmentDate: later }], existingDates: new Map([['A', early]]), orders: [{ id: 'o', amazonOrderId: 'A', shippedAt: early }] })
    expect(s).toEqual({ newDates: [], changedDates: [], orderShippedAt: [] })
    const s2 = planShipmentBatch({ rows: [{ orderId: 'A', shipmentDate: '2026-12-03T09:00:00.000Z' }], existingDates: new Map([['A', early]]), orders: [] })
    expect(s2.changedDates).toEqual([{ amazonOrderId: 'A', shipmentDate: new Date('2026-12-03T09:00:00Z') }])
  })
})
