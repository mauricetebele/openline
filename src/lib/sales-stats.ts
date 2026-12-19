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

const ORDER_PAGE = 200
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

export async function computeSalesStats(query: SalesStatsQuery): Promise<SalesStatsResult> {
  const startDate = query.startDate
  const endDate = query.endDate
  const channel = query.channel || 'all'
  const customerId = query.customerId || ''
  const skuFilter = query.sku?.trim().toLowerCase() || ''
  const includeFba = query.includeFba === true

  const dateFrom = new Date(startDate + 'T00:00:00Z')
  const dateTo = new Date(endDate + 'T23:59:59.999Z')

  const [cogsRows, costCodeRows, allProducts, mskuRows] = await Promise.all([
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
  if (wantMarketplace) {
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

    let cursor: string | undefined
    for (;;) {
      const marketplaceOrders = await prisma.order.findMany({
        where: marketplaceWhere,
        take: ORDER_PAGE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { id: 'asc' },
        select: {
          id: true,
          orderSource: true,
          isReplacement: true,
          marketplaceCommission: true,
          manualShipCost: true,
          label: { select: { shipmentCost: true } },
          items: {
            select: {
              id: true,
              sellerSku: true,
              asin: true,
              title: true,
              quantityOrdered: true,
              itemPrice: true,
              shippingPrice: true,
              bmSerials: true,
            },
          },
          serialAssignments: {
            select: {
              orderItemId: true,
              inventorySerial: { select: serialCostSelect },
            },
          },
        },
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
        for (const sa of order.serialAssignments) {
          const sc = resolveSerialCost(sa)
          const existing = serialCostsByItem.get(sc.orderItemId) ?? { cogs: 0, cc: 0, count: 0 }
          existing.cogs += sc.unitCost
          existing.cc += sc.costCodeAmount
          existing.count += 1
          serialCostsByItem.set(sc.orderItemId, existing)
        }

        const totalSale = order.items.reduce((sum, item) => sum + Number(item.itemPrice ?? 0), 0)

        for (const item of order.items) {
          const sku = item.sellerSku || item.asin || 'UNKNOWN'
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

      if (marketplaceOrders.length < ORDER_PAGE) break
    }
  }

  const wantWholesale = channel === 'all' || channel === 'wholesale'
  if (wantWholesale) {
    const wholesaleWhere: Prisma.SalesOrderWhereInput = {
      fulfillmentStatus: 'SHIPPED',
      OR: [
        { shippedAt: { gte: dateFrom, lte: dateTo } },
        { shippedAt: null, orderDate: { gte: dateFrom, lte: dateTo } },
      ],
    }
    if (customerId) wholesaleWhere.customerId = customerId

    let cursor: string | undefined
    for (;;) {
      const wholesaleOrders = await prisma.salesOrder.findMany({
        where: wholesaleWhere,
        take: ORDER_PAGE,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { id: 'asc' },
        select: {
          id: true,
          total: true,
          shippingCost: true,
          items: {
            select: {
              id: true,
              sku: true,
              title: true,
              quantity: true,
              total: true,
              productId: true,
            },
          },
          serialAssignments: {
            select: {
              salesOrderItemId: true,
              inventorySerial: { select: serialCostSelect },
            },
          },
        },
      })
      if (wholesaleOrders.length === 0) break
      cursor = wholesaleOrders[wholesaleOrders.length - 1].id

      for (const order of wholesaleOrders) {
        const orderTotal = Number(order.total ?? 0)
        const totalShipping = Number(order.shippingCost ?? 0)

        const serialCostsByItem = new Map<string, { cogs: number; cc: number; count: number }>()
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
        }

        for (const item of order.items) {
          const sku = item.sku || 'UNKNOWN'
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

      if (wholesaleOrders.length < ORDER_PAGE) break
    }
  }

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
