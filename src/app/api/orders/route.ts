/**
 * GET    /api/orders?accountId=&tab=pending|unshipped|shipped&page=&pageSize=&search=
 * DELETE /api/orders — delete all orders (admin only, for testing)
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'

type WorkflowStatus = 'PENDING' | 'PROCESSING' | 'AWAITING_VERIFICATION' | 'SHIPPED' | 'CANCELLED'

const TAB_WORKFLOW: Record<string, WorkflowStatus> = {
  pending:   'PENDING',
  unshipped: 'PROCESSING',
  awaiting:  'AWAITING_VERIFICATION',
  shipped:   'SHIPPED',
  cancelled: 'CANCELLED',
}

type SortDir = 'asc' | 'desc'
const SORT_FIELDS: Record<string, keyof Prisma.OrderOrderByWithRelationInput> = {
  olmNumber:            'olmNumber',
  purchaseDate:         'purchaseDate',
  latestShipDate:       'latestShipDate',
  orderTotal:           'orderTotal',
  shipToName:           'shipToName',
  shipToState:          'shipToState',
  workflowStatus:       'workflowStatus',
  shipmentServiceLevel: 'shipmentServiceLevel',
  presetRateAmount:     'presetRateAmount',
}

export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { searchParams } = req.nextUrl
    const accountId = searchParams.get('accountId')?.trim()
    if (!accountId) return NextResponse.json({ error: 'Missing accountId' }, { status: 400 })

    const tabParam = searchParams.get('tab')?.toLowerCase() ?? 'pending'
    const workflowStatus: WorkflowStatus = TAB_WORKFLOW[tabParam] ?? 'PENDING'

    const page     = Math.max(1, Number(searchParams.get('page') ?? '1'))
    const pageSize = Math.min(500, Math.max(1, Number(searchParams.get('pageSize') ?? '50')))
    const skip     = (page - 1) * pageSize
    const search   = searchParams.get('search')?.trim()

    const sortByParam = searchParams.get('sortBy') ?? 'purchaseDate'
    const sortDirParam = (searchParams.get('sortDir') ?? 'desc') as SortDir
    const sortField = SORT_FIELDS[sortByParam] ?? 'purchaseDate'
    const orderBy: Prisma.OrderOrderByWithRelationInput = { [sortField]: sortDirParam }

    const orderSource = searchParams.get('orderSource')?.toLowerCase()

    const where: Prisma.OrderWhereInput = {
      accountId,
      workflowStatus,
      // Exclude Amazon Pending-payment orders from the grid — they exist only
      // for background available-qty calculation, not for fulfillment.
      orderStatus: { not: 'Pending' },
      // Channel filter: narrow to a single order source when requested
      ...(orderSource === 'amazon' || orderSource === 'backmarket'
        ? { orderSource }
        : {}),
      // Prime-only filter (mobile Prime toggle)
      ...(searchParams.get('prime') === '1' ? { isPrime: true } : {}),
      // Accessorial-only filter: synthetic accessory orders use an ACC- order id.
      ...(searchParams.get('accessorial') === '1' ? { amazonOrderId: { startsWith: 'ACC-' } } : {}),
    }

    // Exclude FBA orders (Amazon fulfills those) but KEEP channel-less orders such
    // as accessorial / manual-label orders, whose fulfillmentChannel is null — a
    // plain `{ not: 'AFN' }` drops NULL rows in SQL. Held in AND so search's
    // top-level OR and the dueToday filter compose cleanly.
    where.AND = [{ OR: [{ fulfillmentChannel: { not: 'AFN' } }, { fulfillmentChannel: null }] }]

    if (search) {
      // Only treat the search term as an OLM number when it's purely numeric and
      // within the safe integer range. Otherwise a long tracking number (e.g. a
      // 22-digit USPS number) parses to a value that overflows the 64-bit
      // olmNumber column and Prisma throws "Unable to fit value into a 64-bit
      // signed integer". Requiring all-digits also avoids spurious matches from
      // parseInt("1Z999…") === 1.
      const olmRaw = search.toUpperCase().startsWith('OLM-') ? search.slice(4) : search
      const olmNum = /^\d+$/.test(olmRaw) ? Number(olmRaw) : NaN

      // Find sellerSkus whose mapped internal product SKU matches the search term
      const mappedSkus = await prisma.productGradeMarketplaceSku.findMany({
        where: { product: { sku: { contains: search, mode: 'insensitive' } } },
        select: { sellerSku: true },
      })
      const mappedSellerSkus = mappedSkus.map(m => m.sellerSku)

      where.OR = [
        { amazonOrderId: { contains: search, mode: 'insensitive' } },
        { items: { some: { sellerSku: { contains: search, mode: 'insensitive' } } } },
        { items: { some: { title: { contains: search, mode: 'insensitive' } } } },
        { shipTracking: { contains: search, mode: 'insensitive' } },
        { label: { trackingNumber: { contains: search, mode: 'insensitive' } } },
        ...(Number.isFinite(olmNum) && olmNum <= Number.MAX_SAFE_INTEGER ? [{ olmNumber: olmNum }] : []),
        ...(mappedSellerSkus.length > 0 ? [{ items: { some: { sellerSku: { in: mappedSellerSkus } } } }] : []),
      ]
    }

    // "Ship By Today" filter: ship-by date is today (Pacific) or earlier
    // (overdue). Mirrors the dueOutToday badge semantics in /api/orders/counts.
    // Uses AND so it composes with the search OR above.
    if (searchParams.get('dueToday') === '1') {
      // Exclusive upper bound = Pacific midnight (start of tomorrow PT) as a UTC
      // instant. Amazon stores ship-by as end-of-day Pacific (e.g.
      // 2026-08-13T06:59:59Z = Aug 12 23:59 PDT), so a UTC-midnight bound would
      // be 7-8h too early and wrongly exclude orders due today.
      const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
      const [y, mo, d] = todayStr.split('-').map(Number)
      const guessMs = Date.UTC(y, mo - 1, d + 1)
      const offsetMs =
        new Date(new Date(guessMs).toLocaleString('en-US', { timeZone: 'UTC' })).getTime() -
        new Date(new Date(guessMs).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })).getTime()
      const tomorrowMidnight = new Date(guessMs + offsetMs)
      ;(where.AND as Prisma.OrderWhereInput[]).push({
        OR: [
          { latestShipDate: { lt: tomorrowMidnight } },
          // BM orders store the dispatch deadline in latestDeliveryDate
          { orderSource: 'backmarket', latestDeliveryDate: { lt: tomorrowMidnight } },
        ],
      })
    }

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take: pageSize,
        orderBy,
        include: {
          items: {
            orderBy: { sellerSku: 'asc' },
            include: { grade: { select: { grade: true } } },
          },
          label: {
            select: {
              trackingNumber: true,
              labelFormat:    true,
              carrier:        true,
              serviceCode:    true,
              shipmentCost:   true,
              createdAt:      true,
              isTest:         true,
              ssShipmentId:   true,
            },
          },
          serialAssignments: {
            select: {
              id:          true,
              orderItemId: true,
              inventorySerial: { select: { serialNumber: true } },
            },
          },
          appliedPackagePreset: {
            select: { id: true, name: true },
          },
          // Row "Labels X/N" badge (uploaded Buy Shipping labels).
          _count: { select: { labelUploads: true } },
        },
      }),
    ])

    // Batch-lookup isSerializable for all SKUs across all orders
    const allSkus = Array.from(new Set(
      orders.flatMap(o => o.items.map(i => i.sellerSku).filter((s): s is string => s != null))
    ))
    const serializableProducts = allSkus.length > 0
      ? await prisma.product.findMany({
          where: { sku: { in: allSkus }, isSerializable: true },
          select: { sku: true },
        })
      : []
    const serializableSkus = new Set(serializableProducts.map(p => p.sku))

    // Batch-lookup marketplace SKU → internal SKU + grade mappings
    const mskuMappings = allSkus.length > 0
      ? await prisma.productGradeMarketplaceSku.findMany({
          where: { sellerSku: { in: allSkus } },
          include: { product: { select: { sku: true, isSerializable: true } }, grade: { select: { grade: true } } },
        })
      : []
    const mskuMap = new Map(mskuMappings.map(m => [m.sellerSku, m]))

    // Repeat-customer counts: how many orders this account has from the same buyer
    // (matched on ship-to name + postal). Surfaced so the grid can flag repeat
    // retail buyers — potential wholesale opportunities.
    const normBuyer = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
    const buyerKey = (o: { shipToName: string | null; shipToPostal: string | null }) =>
      `${normBuyer(o.shipToName)}|${normBuyer(o.shipToPostal)}`
    const pageNames = Array.from(new Set(orders.map(o => o.shipToName).filter((n): n is string => !!n)))
    const countByKey = new Map<string, number>()
    if (pageNames.length > 0) {
      const peers = await prisma.order.findMany({
        where: { accountId, shipToName: { in: pageNames }, workflowStatus: { not: 'CANCELLED' } },
        select: { shipToName: true, shipToPostal: true },
      })
      for (const pr of peers) {
        const k = buyerKey(pr)
        countByKey.set(k, (countByKey.get(k) ?? 0) + 1)
      }
    }

    // Compute requiresTransparency + isSerializable + internalSku/gradeName per order item
    const data = orders.map(order => ({
      ...order,
      requiresTransparency: order.items.some(item => item.isTransparency),
      customerOrderCount: order.shipToName ? (countByKey.get(buyerKey(order)) ?? 1) : null,
      items: order.items.map(item => {
        const mapping = item.sellerSku ? mskuMap.get(item.sellerSku) : undefined
        const directMatch = item.sellerSku ? serializableSkus.has(item.sellerSku) : false
        const mappedMatch = mapping?.product.isSerializable ?? false
        return {
          ...item,
          isSerializable: directMatch || mappedMatch,
          internalSku:    mapping?.product.sku ?? null,
          mappedGradeName: item.grade?.grade ?? mapping?.grade?.grade ?? null,
        }
      }),
    }))

    return NextResponse.json({
      data,
      pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[GET /api/orders]', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Delete in dependency order — children with Restrict FK first
  const rmaSerials = await prisma.marketplaceRMASerial.deleteMany({})
  const rmaItems = await prisma.marketplaceRMAItem.deleteMany({})
  const rmas = await prisma.marketplaceRMA.deleteMany({})
  const serialAssignments = await prisma.orderSerialAssignment.deleteMany({})
  const reservations = await prisma.orderInventoryReservation.deleteMany({})
  const labels = await prisma.orderLabel.deleteMany({})
  const batchItems = await prisma.labelBatchItem.deleteMany({})
  const items = await prisma.orderItem.deleteMany({})
  const orders = await prisma.order.deleteMany({})
  const jobs = await prisma.orderSyncJob.deleteMany({})

  return NextResponse.json({
    deleted: {
      orders: orders.count,
      items: items.count,
      labels: labels.count,
      serialAssignments: serialAssignments.count,
      reservations: reservations.count,
      rmas: rmas.count,
      rmaItems: rmaItems.count,
      rmaSerials: rmaSerials.count,
      batchItems: batchItems.count,
      syncJobs: jobs.count,
    },
  })
}
