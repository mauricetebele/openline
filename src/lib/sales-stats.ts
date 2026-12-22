/**
 * Per-SKU sales statistics across Amazon, BackMarket, and Wholesale.
 * Shared by GET /api/sales-stats and GET /api/sales-stats/export so desktop
 * and mobile always show the same numbers.
 *
 * Orders are read in small pages with only the fields the calculation needs.
 * Loading every shipped order (and its address JSON) for a long date range
 * exhausted the serverless function's memory in production.
 */
import { prisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'

export type SalesStatsQuery = {
  startDate: string
  endDate: string
  channel?: string
  customerId?: string
  sku?: string
  includeFba?: boolean
}

export type SalesStatsRow = {
  sku: string
  title: string
  channel: string
  unitsSold: number
  revenue: number
  cogs: number
  commission: number
  shipping: number
  costCodes: number
  profit: number
  margin: number
}

export type SalesStatsSummary = {
  revenue: number
  unitsSold: number
  cogs: number
  commission: number
  shipping: number
  costCodes: number
  profit: number
}

export type SalesStatsResult = {
  summary: SalesStatsSummary
  rows: SalesStatsRow[]
}

export type SalesStatsProgressPhase = 'lookups' | 'counting' | 'orders' | 'finishing'

export type SalesStatsProgress = {
  phase: SalesStatsProgressPhase
  processed: number
  total: number | null
  label: string
}

export type SalesStatsProgressFn = (progress: SalesStatsProgress) => void

const ORDER_PAGE = 1000
const SERIAL_PAGE = 500

const serialCostSelect = {
  productId: true,
  gradeId: true,
  unitCost: true,
  receiptLine: {
    select: {
      purchaseOrderLine: {
        select: {
          unitCost: true,
          costCode: { select: { amount: true } },
        },
      },
    },
  },
} as const

type SerialCost = {
  productId: string
  gradeId: string | null
  unitCost: unknown
  receiptLine: {
    purchaseOrderLine: {
      unitCost: unknown
      costCode: { amount: unknown } | null
    }
  } | null
}

type LoadedMpItem = {
  id: string
  sellerSku: string | null
  asin: string | null
  title: string | null
  quantityOrdered: number
  itemPrice: unknown
  shippingPrice: unknown
  bmSerials: string[] | null
}

type LoadedMpOrder = {
  id: string
  orderSource: string
  isReplacement: boolean | null
  marketplaceCommission: unknown
  manualShipCost: unknown
  label: { shipmentCost: unknown } | null
  items: LoadedMpItem[]
  serialAssignments: { orderItemId: string; inventorySerial: SerialCost }[]
}

type LoadedWsItem = {
  id: string
  sku: string | null
  title: string | null
  quantity: unknown
  total: unknown
  productId: string | null
}

type LoadedWsOrder = {
  id: string
  total: unknown
  shippingCost: unknown
  items: LoadedWsItem[]
  serialAssignments: { salesOrderItemId: string | null; inventorySerial: SerialCost }[]
}

function serialCostFromRow(row: {
  productId: string
  gradeId: string | null
  unitCost: unknown
  polUnitCost: unknown
  costCodeAmount: unknown
}): SerialCost {
  return {
    productId: row.productId,
    gradeId: row.gradeId,
    unitCost: row.unitCost,
    receiptLine: row.polUnitCost == null ? null : {
      purchaseOrderLine: {
        unitCost: row.polUnitCost,
        costCode: row.costCodeAmount == null ? null : { amount: row.costCodeAmount },
      },
    },
  }
}

async function loadMarketplaceOrderPage(opts: {
  dateFrom: Date
  dateTo: Date
  channel: string
  includeFba: boolean
  cursor?: string
}): Promise<LoadedMpOrder[]> {
  const channelFilter = opts.channel === 'amazon' || opts.channel === 'backmarket'
    ? Prisma.sql`AND o."orderSource" = ${opts.channel}`
    : Prisma.empty
  const fbaFilter = opts.includeFba
    ? Prisma.empty
    : Prisma.sql`AND o."fulfillmentChannel" <> 'AFN'`
  const cursorFilter = opts.cursor
    ? Prisma.sql`AND o.id > ${opts.cursor}`
    : Prisma.empty

  const orders = await prisma.$queryRaw<Array<{
    id: string
    orderSource: string
    isReplacement: boolean | null
    marketplaceCommission: unknown
    manualShipCost: unknown
    shipmentCost: unknown
  }>>(Prisma.sql`
    SELECT o.id, o."orderSource", o."isReplacement", o."marketplaceCommission",
           o."manualShipCost", l."shipmentCost"
    FROM orders o
    LEFT JOIN order_labels l ON l."orderId" = o.id
    WHERE o."workflowStatus" = 'SHIPPED'
      AND (
        (o."shippedAt" >= ${opts.dateFrom} AND o."shippedAt" <= ${opts.dateTo})
        OR (o."shippedAt" IS NULL AND o."purchaseDate" >= ${opts.dateFrom} AND o."purchaseDate" <= ${opts.dateTo})
      )
      ${channelFilter}
      ${fbaFilter}
      ${cursorFilter}
    ORDER BY o.id ASC
    LIMIT ${ORDER_PAGE}
  `)
  if (orders.length === 0) return []

  const ids = orders.map((o) => o.id)
  const [items, serials] = await Promise.all([
    prisma.$queryRaw<Array<LoadedMpItem & { orderId: string }>>(Prisma.sql`
      SELECT id, "orderId", "sellerSku", asin, title, "quantityOrdered",
             "itemPrice", "shippingPrice", "bmSerials"
      FROM order_items
      WHERE "orderId" IN (${Prisma.join(ids)})
    `),
    prisma.$queryRaw<Array<{
      orderId: string
      orderItemId: string
      productId: string
      gradeId: string | null
      unitCost: unknown
      polUnitCost: unknown
      costCodeAmount: unknown
    }>>(Prisma.sql`
      SELECT sa."orderId", sa."orderItemId", s."productId", s."gradeId", s."unitCost",
             pol."unitCost" AS "polUnitCost", cc.amount AS "costCodeAmount"
      FROM order_serial_assignments sa
      JOIN inventory_serials s ON s.id = sa."inventorySerialId"
      LEFT JOIN po_receipt_lines rl ON rl.id = s."receiptLineId"
      LEFT JOIN purchase_order_lines pol ON pol.id = rl."purchaseOrderLineId"
      LEFT JOIN cost_codes cc ON cc.id = pol."costCodeId"
      WHERE sa."orderId" IN (${Prisma.join(ids)})
    `),
  ])

  const itemsByOrder = new Map<string, LoadedMpItem[]>()
  for (const item of items) {
    const list = itemsByOrder.get(item.orderId) ?? []
    list.push(item)
    itemsByOrder.set(item.orderId, list)
  }
  const serialsByOrder = new Map<string, LoadedMpOrder['serialAssignments']>()
  for (const row of serials) {
    const list = serialsByOrder.get(row.orderId) ?? []
    list.push({ orderItemId: row.orderItemId, inventorySerial: serialCostFromRow(row) })
    serialsByOrder.set(row.orderId, list)
  }

  return orders.map((o) => ({
    id: o.id,
    orderSource: o.orderSource,
    isReplacement: o.isReplacement,
    marketplaceCommission: o.marketplaceCommission,
    manualShipCost: o.manualShipCost,
    label: o.shipmentCost == null ? null : { shipmentCost: o.shipmentCost },
    items: itemsByOrder.get(o.id) ?? [],
    serialAssignments: serialsByOrder.get(o.id) ?? [],
  }))
}

async function loadWholesaleOrderPage(opts: {
  dateFrom: Date
  dateTo: Date
  customerId: string
  cursor?: string
}): Promise<LoadedWsOrder[]> {
  const customerFilter = opts.customerId
    ? Prisma.sql`AND o."customerId" = ${opts.customerId}`
    : Prisma.empty
  const cursorFilter = opts.cursor
    ? Prisma.sql`AND o.id > ${opts.cursor}`
    : Prisma.empty

  const orders = await prisma.$queryRaw<Array<{
    id: string
    total: unknown
    shippingCost: unknown
  }>>(Prisma.sql`
    SELECT o.id, o.total, o."shippingCost"
    FROM sales_orders o
    WHERE o."fulfillmentStatus" = 'SHIPPED'
      AND (
        (o."shippedAt" >= ${opts.dateFrom} AND o."shippedAt" <= ${opts.dateTo})
        OR (o."shippedAt" IS NULL AND o."orderDate" >= ${opts.dateFrom} AND o."orderDate" <= ${opts.dateTo})
      )
      ${customerFilter}
      ${cursorFilter}
    ORDER BY o.id ASC
    LIMIT ${ORDER_PAGE}
  `)
  if (orders.length === 0) return []

  const ids = orders.map((o) => o.id)
  const [items, serials] = await Promise.all([
    prisma.$queryRaw<Array<LoadedWsItem & { orderId: string }>>(Prisma.sql`
      SELECT id, "orderId", sku, title, quantity, total, "productId"
      FROM sales_order_items
      WHERE "orderId" IN (${Prisma.join(ids)})
    `),
    prisma.$queryRaw<Array<{
      salesOrderId: string
      salesOrderItemId: string | null
      productId: string
      gradeId: string | null
      unitCost: unknown
      polUnitCost: unknown
      costCodeAmount: unknown
    }>>(Prisma.sql`
      SELECT sa."salesOrderId", sa."salesOrderItemId", s."productId", s."gradeId", s."unitCost",
             pol."unitCost" AS "polUnitCost", cc.amount AS "costCodeAmount"
      FROM sales_order_serial_assignments sa
      JOIN inventory_serials s ON s.id = sa."serialId"
      LEFT JOIN po_receipt_lines rl ON rl.id = s."receiptLineId"
      LEFT JOIN purchase_order_lines pol ON pol.id = rl."purchaseOrderLineId"
      LEFT JOIN cost_codes cc ON cc.id = pol."costCodeId"
      WHERE sa."salesOrderId" IN (${Prisma.join(ids)})
    `),
  ])

  const itemsByOrder = new Map<string, LoadedWsItem[]>()
  for (const item of items) {
    const list = itemsByOrder.get(item.orderId) ?? []
    list.push(item)
    itemsByOrder.set(item.orderId, list)
  }
  const serialsByOrder = new Map<string, LoadedWsOrder['serialAssignments']>()
  for (const row of serials) {
    const list = serialsByOrder.get(row.salesOrderId) ?? []
    list.push({ salesOrderItemId: row.salesOrderItemId, inventorySerial: serialCostFromRow(row) })
    serialsByOrder.set(row.salesOrderId, list)
  }

  return orders.map((o) => ({
    id: o.id,
    total: o.total,
    shippingCost: o.shippingCost,
    items: itemsByOrder.get(o.id) ?? [],
    serialAssignments: serialsByOrder.get(o.id) ?? [],
  }))
}

type SkuBucket = {
  sku: string
  title: string
  sources: Set<string>
  unitsSold: number
  revenue: number
  cogs: number
  commission: number
  shipping: number
  costCodes: number
}

export async function computeSalesStats(
  query: SalesStatsQuery,
  onProgress?: SalesStatsProgressFn,
): Promise<SalesStatsResult> {
  const startDate = query.startDate
  const endDate = query.endDate
  const channel = query.channel || 'all'
  const customerId = query.customerId || ''
  const skuFilter = query.sku?.trim().toLowerCase() || ''
  const includeFba = query.includeFba === true

  const dateFrom = new Date(startDate + 'T00:00:00Z')
  const dateTo = new Date(endDate + 'T23:59:59.999Z')

  const report = (progress: SalesStatsProgress) => { onProgress?.(progress) }
  report({ phase: 'lookups', processed: 0, total: null, label: 'Loading cost lookups…' })

  const [cogsRows, costCodeRows, allProducts, mskuRows, gradeRows] = await Promise.all([
    prisma.$queryRaw<
      { productId: string; gradeId: string | null; unitCost: number }[]
    >(Prisma.sql`
      SELECT DISTINCT ON ("productId", "gradeId")
        "productId", "gradeId", "unitCost"::float8 as "unitCost"
      FROM purchase_order_lines
      ORDER BY "productId", "gradeId", "createdAt" DESC
    `),
    prisma.$queryRaw<
      { productId: string; gradeId: string | null; amount: number }[]
    >(Prisma.sql`
      SELECT DISTINCT ON (pol."productId", pol."gradeId")
        pol."productId", pol."gradeId", cc."amount"::float8 as "amount"
      FROM purchase_order_lines pol
      JOIN cost_codes cc ON cc.id = pol."costCodeId"
      WHERE pol."costCodeId" IS NOT NULL
      ORDER BY pol."productId", pol."gradeId", pol."createdAt" DESC
    `),
    prisma.product.findMany({ select: { id: true, sku: true } }),
    prisma.productGradeMarketplaceSku.findMany({
      select: { sellerSku: true, productId: true, gradeId: true },
    }),
    prisma.grade.findMany({ select: { id: true, grade: true } }),
  ])

  const cogsMap = new Map<string, number>()
  const cogsProductOnly = new Map<string, number>()
  for (const row of cogsRows) {
    cogsMap.set(`${row.productId}:${row.gradeId ?? ''}`, row.unitCost)
    if (!cogsProductOnly.has(row.productId)) {
      cogsProductOnly.set(row.productId, row.unitCost)
    }
  }

  const costCodeMap = new Map<string, number>()
  const costCodeProductOnly = new Map<string, number>()
  for (const row of costCodeRows) {
    costCodeMap.set(`${row.productId}:${row.gradeId ?? ''}`, row.amount)
    if (!costCodeProductOnly.has(row.productId)) {
      costCodeProductOnly.set(row.productId, row.amount)
    }
  }

  const skuMap = new Map<string, { productId: string; gradeId: string | null }>()
  for (const p of allProducts) skuMap.set(p.sku, { productId: p.id, gradeId: null })
  for (const m of mskuRows) skuMap.set(m.sellerSku, { productId: m.productId, gradeId: m.gradeId })

  // Sales stats group by INTERNAL product SKU + grade (not the marketplace seller
  // SKU). Resolve a product/grade to its display key "INTERNAL-SKU [Grade]".
  const productSkuById = new Map(allProducts.map(p => [p.id, p.sku]))
  const gradeLabelById = new Map(gradeRows.map(g => [g.id, g.grade]))
  function internalSkuGradeKey(productId: string | null | undefined, gradeId: string | null | undefined, fallbackSku: string): string {
    const base = (productId && productSkuById.get(productId)) || fallbackSku
    const gradeLabel = gradeId ? gradeLabelById.get(gradeId) : null
    return gradeLabel ? `${base} [${gradeLabel}]` : base
  }

  function resolveSerialCost(sa: { orderItemId: string; inventorySerial: SerialCost }) {
    const serial = sa.inventorySerial
    const polCost = serial.receiptLine?.purchaseOrderLine
    if (polCost) {
      return {
        orderItemId: sa.orderItemId,
        unitCost: Number(polCost.unitCost),
        costCodeAmount: polCost.costCode ? Number(polCost.costCode.amount) : 0,
      }
    }
    if (serial.unitCost != null && Number(serial.unitCost) > 0) {
      return {
        orderItemId: sa.orderItemId,
        unitCost: Number(serial.unitCost),
        costCodeAmount: 0,
      }
    }
    const key = `${serial.productId}:${serial.gradeId ?? ''}`
    return {
      orderItemId: sa.orderItemId,
      unitCost: cogsMap.get(key) ?? cogsProductOnly.get(serial.productId) ?? 0,
      costCodeAmount: costCodeMap.get(key) ?? costCodeProductOnly.get(serial.productId) ?? 0,
    }
  }

  const skuBuckets = new Map<string, SkuBucket>()

  function getOrCreateBucket(sku: string, title: string, source: string): SkuBucket {
    let bucket = skuBuckets.get(sku)
    if (!bucket) {
      bucket = { sku, title, sources: new Set(), unitsSold: 0, revenue: 0, cogs: 0, commission: 0, shipping: 0, costCodes: 0 }
      skuBuckets.set(sku, bucket)
    }
    bucket.sources.add(source)
    if (!bucket.title && title) bucket.title = title
    return bucket
  }

  const wantMarketplace = channel === 'all' || channel === 'amazon' || channel === 'backmarket'
  const marketplaceWhere: Prisma.OrderWhereInput = {
    workflowStatus: 'SHIPPED',
    ...(!includeFba ? { fulfillmentChannel: { not: 'AFN' } } : {}),
    OR: [
      { shippedAt: { gte: dateFrom, lte: dateTo } },
      { shippedAt: null, purchaseDate: { gte: dateFrom, lte: dateTo } },
    ],
  }
  if (channel === 'amazon') marketplaceWhere.orderSource = 'amazon'
  if (channel === 'backmarket') marketplaceWhere.orderSource = 'backmarket'

  const wantWholesale = channel === 'all' || channel === 'wholesale'
  const wholesaleWhere: Prisma.SalesOrderWhereInput = {
    fulfillmentStatus: 'SHIPPED',
    OR: [
      { shippedAt: { gte: dateFrom, lte: dateTo } },
      { shippedAt: null, orderDate: { gte: dateFrom, lte: dateTo } },
    ],
  }
  if (customerId) wholesaleWhere.customerId = customerId

  report({ phase: 'counting', processed: 0, total: null, label: 'Counting orders in this date range…' })
  const [marketplaceTotal, wholesaleTotal] = await Promise.all([
    wantMarketplace ? prisma.order.count({ where: marketplaceWhere }) : Promise.resolve(0),
    wantWholesale ? prisma.salesOrder.count({ where: wholesaleWhere }) : Promise.resolve(0),
  ])
  const ordersTotal = marketplaceTotal + wholesaleTotal
  let processed = 0
  report({
    phase: 'orders',
    processed,
    total: ordersTotal,
    label: ordersTotal === 0 ? 'No matching orders' : `Processed 0 of ${ordersTotal.toLocaleString()} orders`,
  })

  if (wantMarketplace) {
    let cursor: string | undefined
    for (;;) {
      const marketplaceOrders = await loadMarketplaceOrderPage({
        dateFrom, dateTo, channel, includeFba, cursor,
      })
      if (marketplaceOrders.length === 0) break
      cursor = marketplaceOrders[marketplaceOrders.length - 1].id

      const bmSerialNumbers: string[] = []
      for (const order of marketplaceOrders) {
        if (order.orderSource !== 'backmarket') continue
        for (const item of order.items) {
          const serials = item.bmSerials as string[] | null
          if (serials?.length) bmSerialNumbers.push(...serials)
        }
      }

      const bmSerialCostMap = new Map<string, { unitCost: number; costCodeAmount: number }>()
      for (let i = 0; i < bmSerialNumbers.length; i += SERIAL_PAGE) {
        const chunk = bmSerialNumbers.slice(i, i + SERIAL_PAGE)
        const bmSerials = await prisma.inventorySerial.findMany({
          where: { serialNumber: { in: chunk } },
          select: {
            serialNumber: true,
            ...serialCostSelect,
          },
        })
        for (const s of bmSerials) {
          const pol = s.receiptLine?.purchaseOrderLine
          const key = `${s.productId}:${s.gradeId ?? ''}`
          let resolvedCost: number
          let resolvedCC: number
          if (pol) {
            resolvedCost = Number(pol.unitCost)
            resolvedCC = pol.costCode ? Number(pol.costCode.amount) : 0
          } else if (s.unitCost != null && Number(s.unitCost) > 0) {
            resolvedCost = Number(s.unitCost)
            resolvedCC = 0
          } else {
            resolvedCost = cogsMap.get(key) ?? cogsProductOnly.get(s.productId) ?? 0
            resolvedCC = costCodeMap.get(key) ?? costCodeProductOnly.get(s.productId) ?? 0
          }
          bmSerialCostMap.set(s.serialNumber, { unitCost: resolvedCost, costCodeAmount: resolvedCC })
        }
      }

      for (const order of marketplaceOrders) {
        const isRepl = order.isReplacement === true
        const totalCommission = Number(order.marketplaceCommission ?? 0)
        const totalShipping = Number(order.label?.shipmentCost ?? order.manualShipCost ?? 0)

        const serialCostsByItem = new Map<string, { cogs: number; cc: number; count: number }>()
        // Representative product/grade per item (the first serial sold) — the
        // source of truth for the internal-SKU+grade grouping key.
        const serialPgByItem = new Map<string, { productId: string; gradeId: string | null }>()
        for (const sa of order.serialAssignments) {
          const sc = resolveSerialCost(sa)
          const existing = serialCostsByItem.get(sc.orderItemId) ?? { cogs: 0, cc: 0, count: 0 }
          existing.cogs += sc.unitCost
          existing.cc += sc.costCodeAmount
          existing.count += 1
          serialCostsByItem.set(sc.orderItemId, existing)
          if (!serialPgByItem.has(sc.orderItemId)) {
            serialPgByItem.set(sc.orderItemId, { productId: sa.inventorySerial.productId, gradeId: sa.inventorySerial.gradeId })
          }
        }

        const totalSale = order.items.reduce((sum, item) => sum + Number(item.itemPrice ?? 0), 0)

        for (const item of order.items) {
          // Group by internal SKU + grade: prefer the serial actually sold, else
          // the marketplace-SKU → product/grade mapping, else the raw seller SKU.
          const pg = serialPgByItem.get(item.id) ?? (item.sellerSku ? skuMap.get(item.sellerSku) : null)
          const sku = internalSkuGradeKey(pg?.productId, pg?.gradeId, item.sellerSku || item.asin || 'UNKNOWN')
          const title = item.title || ''
          const bucket = getOrCreateBucket(sku, title, order.orderSource)

          const qty = item.quantityOrdered
          bucket.unitsSold += qty

          if (isRepl) continue

          const itemSale = Number(item.itemPrice ?? 0) + Number(item.shippingPrice ?? 0)
          const proportion = totalSale > 0 ? Number(item.itemPrice ?? 0) / totalSale : 0

          let itemCogs = 0
          let itemCostCodes = 0
          const serialCosts = serialCostsByItem.get(item.id)
          if (serialCosts && serialCosts.count > 0) {
            itemCogs = serialCosts.cogs
            itemCostCodes = serialCosts.cc
          } else {
            const bmSerials = item.bmSerials as string[] | null
            if (bmSerials?.length) {
              for (const sn of bmSerials) {
                const sc = bmSerialCostMap.get(sn)
                if (sc) {
                  itemCogs += sc.unitCost
                  itemCostCodes += sc.costCodeAmount
                }
              }
            } else {
              const mapping = item.sellerSku ? skuMap.get(item.sellerSku) : null
              if (mapping) {
                const key = `${mapping.productId}:${mapping.gradeId ?? ''}`
                itemCogs = (cogsMap.get(key) ?? cogsProductOnly.get(mapping.productId) ?? 0) * qty
                itemCostCodes = (costCodeMap.get(key) ?? costCodeProductOnly.get(mapping.productId) ?? 0) * qty
              }
            }
          }

          bucket.revenue += itemSale
          bucket.cogs += itemCogs
          bucket.commission += totalCommission * proportion
          bucket.shipping += totalShipping * proportion
          bucket.costCodes += itemCostCodes
        }
      }

      processed += marketplaceOrders.length
      report({
        phase: 'orders',
        processed,
        total: ordersTotal,
        label: `Processed ${processed.toLocaleString()} of ${ordersTotal.toLocaleString()} orders`,
      })

      if (marketplaceOrders.length < ORDER_PAGE) break
    }
  }

  if (wantWholesale) {
    let cursor: string | undefined
    for (;;) {
      const wholesaleOrders = await loadWholesaleOrderPage({
        dateFrom, dateTo, customerId, cursor,
      })
      if (wholesaleOrders.length === 0) break
      cursor = wholesaleOrders[wholesaleOrders.length - 1].id

      for (const order of wholesaleOrders) {
        const orderTotal = Number(order.total ?? 0)
        const totalShipping = Number(order.shippingCost ?? 0)

        const serialCostsByItem = new Map<string, { cogs: number; cc: number; count: number }>()
        const serialPgByItem = new Map<string, { productId: string; gradeId: string | null }>()
        for (const sa of order.serialAssignments) {
          const serial = sa.inventorySerial
          const polCost = serial.receiptLine?.purchaseOrderLine
          const itemId = sa.salesOrderItemId ?? ''
          const existing = serialCostsByItem.get(itemId) ?? { cogs: 0, cc: 0, count: 0 }
          if (polCost) {
            existing.cogs += Number(polCost.unitCost)
            existing.cc += polCost.costCode ? Number(polCost.costCode.amount) : 0
          } else if (serial.unitCost != null && Number(serial.unitCost) > 0) {
            existing.cogs += Number(serial.unitCost)
          } else {
            const key = `${serial.productId}:${serial.gradeId ?? ''}`
            existing.cogs += cogsMap.get(key) ?? cogsProductOnly.get(serial.productId) ?? 0
            existing.cc += costCodeMap.get(key) ?? costCodeProductOnly.get(serial.productId) ?? 0
          }
          existing.count += 1
          serialCostsByItem.set(itemId, existing)
          if (!serialPgByItem.has(itemId)) {
            serialPgByItem.set(itemId, { productId: serial.productId, gradeId: serial.gradeId })
          }
        }

        for (const item of order.items) {
          // Group by internal SKU + grade: prefer the serial actually sold, else
          // the line's own product id (wholesale lines carry productId directly).
          const pg = serialPgByItem.get(item.id) ?? (item.productId ? { productId: item.productId, gradeId: null } : null)
          const sku = internalSkuGradeKey(pg?.productId, pg?.gradeId, item.sku || 'UNKNOWN')
          const title = item.title || ''
          const bucket = getOrCreateBucket(sku, title, 'wholesale')

          const qty = Number(item.quantity)
          bucket.unitsSold += qty

          const itemSale = Number(item.total ?? 0)
          const proportion = orderTotal > 0 ? itemSale / orderTotal : 0

          let itemCogs = 0
          let itemCostCodes = 0
          const serialCosts = serialCostsByItem.get(item.id)
          if (serialCosts && serialCosts.count > 0) {
            itemCogs = serialCosts.cogs
            itemCostCodes = serialCosts.cc
          } else if (item.productId) {
            const key = `${item.productId}:`
            itemCogs = (cogsMap.get(key) ?? cogsProductOnly.get(item.productId) ?? 0) * qty
            itemCostCodes = (costCodeMap.get(key) ?? costCodeProductOnly.get(item.productId) ?? 0) * qty
          }

          bucket.revenue += itemSale
          bucket.cogs += itemCogs
          bucket.commission += 0
          bucket.shipping += totalShipping * proportion
          bucket.costCodes += itemCostCodes
        }
      }

      processed += wholesaleOrders.length
      report({
        phase: 'orders',
        processed,
        total: ordersTotal,
        label: `Processed ${processed.toLocaleString()} of ${ordersTotal.toLocaleString()} orders`,
      })

      if (wholesaleOrders.length < ORDER_PAGE) break
    }
  }

  report({
    phase: 'finishing',
    processed: ordersTotal,
    total: ordersTotal,
    label: 'Building SKU totals…',
  })

  let rows: SalesStatsRow[] = Array.from(skuBuckets.values()).map((b) => {
    const profit = b.revenue - b.cogs - b.commission - b.shipping - b.costCodes
    const margin = b.revenue > 0 ? (profit / b.revenue) * 100 : 0
    const sources = Array.from(b.sources)
    return {
      sku: b.sku,
      title: b.title,
      channel: sources.length === 1 ? sources[0] : 'mixed',
      unitsSold: b.unitsSold,
      revenue: Math.round(b.revenue * 100) / 100,
      cogs: Math.round(b.cogs * 100) / 100,
      commission: Math.round(b.commission * 100) / 100,
      shipping: Math.round(b.shipping * 100) / 100,
      costCodes: Math.round(b.costCodes * 100) / 100,
      profit: Math.round(profit * 100) / 100,
      margin: Math.round(margin * 10) / 10,
    }
  })

  if (skuFilter) {
    rows = rows.filter((r) => r.sku.toLowerCase().includes(skuFilter))
  }

  rows.sort((a, b) => b.revenue - a.revenue)

  const summary: SalesStatsSummary = {
    revenue: rows.reduce((s, r) => s + r.revenue, 0),
    unitsSold: rows.reduce((s, r) => s + r.unitsSold, 0),
    cogs: rows.reduce((s, r) => s + r.cogs, 0),
    commission: rows.reduce((s, r) => s + r.commission, 0),
    shipping: rows.reduce((s, r) => s + r.shipping, 0),
    costCodes: rows.reduce((s, r) => s + r.costCodes, 0),
    profit: rows.reduce((s, r) => s + r.profit, 0),
  }

  return { summary, rows }
}

export function salesStatsQueryFromSearch(searchParams: URLSearchParams): SalesStatsQuery | { error: string } {
  const startDate = searchParams.get('startDate')
  const endDate = searchParams.get('endDate')
  if (!startDate || !endDate) return { error: 'startDate and endDate are required' }
  return {
    startDate,
    endDate,
    channel: searchParams.get('channel') || 'all',
    customerId: searchParams.get('customerId') || '',
    sku: searchParams.get('sku') || '',
    includeFba: searchParams.get('includeFba') === 'true',
  }
}
