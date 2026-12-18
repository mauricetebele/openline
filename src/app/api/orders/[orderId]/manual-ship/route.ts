/**
 * POST /api/orders/[orderId]/manual-ship
 *
 * Manually mark an order as shipped with carrier + tracking info.
 * Assigns serial numbers (marks them SOLD) and advances workflow → SHIPPED.
 * LOCAL ONLY — does NOT push shipment details to any marketplace.
 *
 * Body (either shape):
 *   packages: Array<{ carrier: string; tracking: string; cost?: number }>  // one per package
 *   — or legacy single-package —
 *   carrier: string; tracking: string; shippingCost?: number
 *
 *   assignments: Array<{
 *     orderItemId:   string
 *     serialNumbers: string[]   // one per qty (for serializable products)
 *   }>
 *
 * Multiple packages are stored as OrderShipmentPackage rows. The order's
 * shipCarrier/shipTracking hold package #1 (primary for single-value readers);
 * manualShipCost = sum of the package costs.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { repairLockGuard } from '@/lib/repair-lock'

export const dynamic = 'force-dynamic'

interface AssignmentInput {
  orderItemId: string
  serialNumbers: string[]
}

interface PackageInput {
  carrier: string
  tracking: string
  cost?: number | string | null
}

export async function POST(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { items: true },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

  // Allow from any non-shipped, non-cancelled status
  if (order.workflowStatus === 'SHIPPED') {
    return NextResponse.json({ error: 'Order is already shipped' }, { status: 409 })
  }
  if (order.workflowStatus === 'CANCELLED') {
    return NextResponse.json({ error: 'Order is cancelled' }, { status: 409 })
  }

  const body = await req.json() as {
    carrier?: string
    tracking?: string
    shippingCost?: number
    packages?: PackageInput[]
    assignments: AssignmentInput[]
  }
  const { assignments = [] } = body

  // Normalize to a packages[] list. Accept the new multi-package shape, or wrap
  // the legacy single carrier/tracking/shippingCost (still sent by BmShipModal).
  const rawPackages: PackageInput[] = Array.isArray(body.packages) && body.packages.length > 0
    ? body.packages
    : [{ carrier: body.carrier ?? '', tracking: body.tracking ?? '', cost: body.shippingCost }]

  const packages: { carrier: string; tracking: string; cost: number | null }[] = []
  for (let i = 0; i < rawPackages.length; i++) {
    const p = rawPackages[i]
    if (!p.carrier?.trim()) return NextResponse.json({ error: `carrier is required for package ${i + 1}` }, { status: 400 })
    if (!p.tracking?.trim()) return NextResponse.json({ error: `tracking is required for package ${i + 1}` }, { status: 400 })
    const costNum = p.cost == null || p.cost === '' ? null : Number(p.cost)
    if (costNum != null && (!Number.isFinite(costNum) || costNum < 0)) {
      return NextResponse.json({ error: `cost for package ${i + 1} must be 0 or more` }, { status: 400 })
    }
    packages.push({ carrier: p.carrier.trim(), tracking: p.tracking.trim(), cost: costNum })
  }

  // Primary (package #1) values for single-value readers; cost total = sum.
  const carrier = packages[0].carrier
  const tracking = packages[0].tracking
  const shippingCost = packages.reduce((s, p) => s + (p.cost ?? 0), 0)

  // ── Validate every serial before touching the DB ──────────────────────────
  const resolvedSerials: {
    orderItemId: string
    serialId: string
    serialNumber: string
  }[] = []

  for (const a of assignments) {
    const orderItem = order.items.find(i => i.id === a.orderItemId)
    if (!orderItem) {
      return NextResponse.json({ error: `Order item ${a.orderItemId} not found` }, { status: 400 })
    }
    if (!orderItem.sellerSku) {
      return NextResponse.json({ error: `Order item ${a.orderItemId} has no SKU` }, { status: 400 })
    }

    // Resolve the product: direct SKU match, then fall back to the marketplace
    // SKU mapping (marketplace orders carry a seller SKU, not the product SKU).
    // Trim + case-insensitive so a stray space/case can't cause a false miss.
    const lookupSku = orderItem.sellerSku.trim()
    let product = await prisma.product.findFirst({ where: { sku: { equals: lookupSku, mode: 'insensitive' } } })
    if (!product) {
      const msku = await prisma.productGradeMarketplaceSku.findFirst({
        where: { sellerSku: { equals: lookupSku, mode: 'insensitive' } },
        include: { product: true },
      })
      product = msku?.product ?? null
    }
    if (!product) {
      return NextResponse.json(
        { error: `No product found for SKU "${orderItem.sellerSku}"` },
        { status: 400 },
      )
    }

    for (const sn of a.serialNumbers) {
      const serial = await prisma.inventorySerial.findFirst({
        where: { serialNumber: { equals: sn, mode: 'insensitive' } },
        include: { product: true, orderAssignments: { include: { order: { select: { workflowStatus: true } } } } },
      })

      if (!serial) {
        return NextResponse.json({ error: `Serial "${sn}" not found in inventory` }, { status: 422 })
      }
      if (serial.productId !== product.id) {
        return NextResponse.json(
          { error: `Serial "${sn}" belongs to SKU "${serial.product.sku}", expected "${orderItem.sellerSku}"` },
          { status: 422 },
        )
      }
      // Enforce grade constraint: use order item's gradeId, fall back to marketplace SKU mapping
      let expectedGradeId = orderItem.gradeId as string | null
      if (!expectedGradeId) {
        const msku = await prisma.productGradeMarketplaceSku.findFirst({
          where: { sellerSku: orderItem.sellerSku! },
          select: { gradeId: true },
        })
        expectedGradeId = msku?.gradeId ?? null
      }
      if (expectedGradeId && serial.gradeId !== expectedGradeId) {
        const expectedGrade = await prisma.grade.findUnique({ where: { id: expectedGradeId }, select: { grade: true } })
        const serialGrade = serial.gradeId
          ? (await prisma.grade.findUnique({ where: { id: serial.gradeId }, select: { grade: true } }))?.grade ?? 'Unknown'
          : 'No grade'
        return NextResponse.json(
          { error: `Serial "${sn}" is grade "${serialGrade}", expected "${expectedGrade?.grade ?? expectedGradeId}"` },
          { status: 422 },
        )
      }
      if (!expectedGradeId && serial.gradeId) {
        const serialGrade = (await prisma.grade.findUnique({ where: { id: serial.gradeId }, select: { grade: true } }))?.grade ?? 'Unknown'
        return NextResponse.json(
          { error: `Serial "${sn}" is grade "${serialGrade}", expected an ungraded unit` },
          { status: 422 },
        )
      }
      // Only block if assigned to an active (non-terminal) order
      const hasActiveAssignment = serial.orderAssignments.some(a =>
        !['SHIPPED', 'CANCELLED'].includes(a.order.workflowStatus)
      )
      if (hasActiveAssignment) {
        return NextResponse.json({ error: `Serial "${sn}" is already assigned to another order` }, { status: 422 })
      }
      if (serial.status !== 'IN_STOCK') {
        return NextResponse.json({ error: `Serial "${sn}" is not in stock (status: ${serial.status})` }, { status: 422 })
      }

      resolvedSerials.push({ orderItemId: a.orderItemId, serialId: serial.id, serialNumber: sn })
    }
  }

  // Serials out at a repair vendor (new or pre-assigned to this order) can't be
  // shipped until they are received back through their repair order.
  {
    const preAssigned = await prisma.orderSerialAssignment.findMany({ where: { orderId: params.orderId }, select: { inventorySerialId: true } })
    const repairBlocked = await repairLockGuard(prisma, [...resolvedSerials.map(r => r.serialId), ...preAssigned.map(a => a.inventorySerialId)])
    if (repairBlocked) return repairBlocked
  }

  // ── Build sale notes ──────────────────────────────────────────────────────
  const noteParts = [`Manual Ship — ${order.orderSource === 'backmarket' ? 'BackMarket' : 'Amazon'} Order ${order.amazonOrderId}`]
  if (order.shipToName) noteParts.push(`Buyer: ${order.shipToName}`)
  noteParts.push(packages.map(p => `${p.carrier} ${p.tracking}`).join(' | '))
  const saleNotes = noteParts.join(' · ')

  // ── Apply all changes in a transaction ────────────────────────────────────
  await prisma.$transaction(async tx => {
    for (const r of resolvedSerials) {
      const serial = await tx.inventorySerial.findUnique({
        where: { id: r.serialId },
        select: { locationId: true },
      })

      await tx.inventorySerial.update({
        where: { id: r.serialId },
        data: { status: 'OUT_OF_STOCK' },
      })

      await tx.orderSerialAssignment.create({
        data: {
          orderId: params.orderId,
          orderItemId: r.orderItemId,
          inventorySerialId: r.serialId,
        },
      })

      await tx.serialHistory.create({
        data: {
          inventorySerialId: r.serialId,
          eventType: 'SALE',
          orderId: params.orderId,
          locationId: serial?.locationId ?? null,
          userId: user.dbId,
          notes: saleNotes,
        },
      })
    }

    // For BackMarket orders: also save serials as bmSerials on each OrderItem
    if (order.orderSource === 'backmarket') {
      const serialsByItem = new Map<string, string[]>()
      for (const r of resolvedSerials) {
        const arr = serialsByItem.get(r.orderItemId) ?? []
        arr.push(r.serialNumber)
        serialsByItem.set(r.orderItemId, arr)
      }
      for (const [orderItemId, serials] of Array.from(serialsByItem.entries())) {
        await tx.orderItem.update({
          where: { id: orderItemId },
          data: { bmSerials: serials },
        })
      }
    }

    // Mark any pre-assigned serials (from earlier serialization) as SOLD
    const existingAssignments = await tx.orderSerialAssignment.findMany({
      where: { orderId: params.orderId },
      include: { inventorySerial: { select: { id: true, status: true, locationId: true } } },
    })
    for (const sa of existingAssignments) {
      if (sa.inventorySerial.status === 'IN_STOCK') {
        await tx.inventorySerial.update({
          where: { id: sa.inventorySerialId },
          data: { status: 'OUT_OF_STOCK' },
        })
        await tx.serialHistory.create({
          data: {
            inventorySerialId: sa.inventorySerialId,
            eventType: 'SALE',
            orderId: params.orderId,
            locationId: sa.inventorySerial.locationId,
            userId: user.dbId,
            notes: saleNotes,
          },
        })
      }
    }

    // Release inventory reservations — qty was already decremented during processing
    await tx.orderInventoryReservation.deleteMany({ where: { orderId: params.orderId } })

    // Persist one row per package (replace any prior rows for idempotency)
    await tx.orderShipmentPackage.deleteMany({ where: { orderId: params.orderId } })
    await tx.orderShipmentPackage.createMany({
      data: packages.map((p, i) => ({
        orderId: params.orderId,
        carrier: p.carrier,
        trackingNumber: p.tracking,
        cost: p.cost,
        sequence: i + 1,
      })),
    })

    // Advance workflow to SHIPPED. shipCarrier/shipTracking hold package #1 as the
    // primary for single-value readers; manualShipCost is the sum of package costs.
    await tx.order.update({
      where: { id: params.orderId },
      data: {
        workflowStatus: 'SHIPPED',
        shipCarrier: carrier,
        shipTracking: tracking,
        shippedAt: new Date(),
        ...(shippingCost > 0 ? { manualShipCost: shippingCost } : {}),
      },
    })
  })

  return NextResponse.json({ success: true })
}
