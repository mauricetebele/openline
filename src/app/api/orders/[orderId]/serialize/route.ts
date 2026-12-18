/**
 * POST /api/orders/[orderId]/serialize
 * Assigns validated serial numbers to order items and advances order → SHIPPED.
 *
 * Body: {
 *   assignments: Array<{
 *     orderItemId: string       // Order.items[].id
 *     serialNumbers: string[]   // one per qty (for serializable products)
 *   }>
 * }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { repairLockGuard } from '@/lib/repair-lock'
import { decrypt } from '@/lib/crypto'
import { BackMarketClient } from '@/lib/backmarket/client'

export const dynamic = 'force-dynamic'

interface AssignmentInput {
  orderItemId:   string
  serialNumbers: string[]
}

/** Adjust InventoryItem.qty at (product, grade, location) by `delta` (may be negative). */
async function adjustQty(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  productId: string, gradeId: string | null, locationId: string, delta: number,
): Promise<void> {
  if (delta === 0) return
  if (gradeId) {
    await tx.inventoryItem.upsert({
      where: { productId_locationId_gradeId: { productId, locationId, gradeId } },
      create: { productId, locationId, gradeId, qty: Math.max(0, delta) },
      update: { qty: { increment: delta } },
    })
  } else {
    const ex = await tx.inventoryItem.findFirst({ where: { productId, locationId, gradeId: null } })
    if (ex) await tx.inventoryItem.update({ where: { id: ex.id }, data: { qty: { increment: delta } } })
    else await tx.inventoryItem.create({ data: { productId, locationId, gradeId: null, qty: Math.max(0, delta) } })
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where:   { id: params.orderId },
    include: { items: true, label: { select: { trackingNumber: true, carrier: true, serviceCode: true, shipmentCost: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.workflowStatus !== 'AWAITING_VERIFICATION' && order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Order must be in PROCESSING or AWAITING_VERIFICATION status' }, { status: 409 })
  }

  const { assignments }: { assignments: AssignmentInput[] } = await req.json()
  if (!Array.isArray(assignments)) {
    return NextResponse.json({ error: 'assignments array is required' }, { status: 400 })
  }

  // ── Validate every serial before touching the DB ───────────────────────────
  const resolvedSerials: {
    orderItemId: string
    serialId:    string
    serialNumber: string
    alreadyAssigned: boolean
  }[] = []

  for (const a of assignments) {
    const orderItem = order.items.find(i => i.id === a.orderItemId)
    if (!orderItem) {
      return NextResponse.json({ error: `Order item ${a.orderItemId} not found` }, { status: 400 })
    }
    if (!orderItem.sellerSku) {
      return NextResponse.json({ error: `Order item ${a.orderItemId} has no SKU` }, { status: 400 })
    }

    // Try direct product match first, then fall back to marketplace SKU mapping.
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
        where:   { serialNumber: { equals: sn, mode: 'insensitive' } },
        include: { product: true, orderAssignments: { include: { order: { select: { workflowStatus: true } } } } },
      })

      if (!serial) {
        return NextResponse.json(
          { error: `Serial "${sn}" not found in inventory` },
          { status: 422 },
        )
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
      // Only block if assigned to a different active (non-terminal) order
      const hasActiveAssignment = serial.orderAssignments.some(a =>
        a.orderId !== params.orderId &&
        !['SHIPPED', 'CANCELLED'].includes(a.order.workflowStatus)
      )
      if (hasActiveAssignment) {
        return NextResponse.json(
          { error: `Serial "${sn}" is already assigned to another order` },
          { status: 422 },
        )
      }
      if (serial.status !== 'IN_STOCK') {
        return NextResponse.json(
          { error: `Serial "${sn}" is not in stock (status: ${serial.status})` },
          { status: 422 },
        )
      }

      const alreadyAssigned = serial.orderAssignments.some(a => a.orderId === params.orderId)
      resolvedSerials.push({ orderItemId: a.orderItemId, serialId: serial.id, serialNumber: sn, alreadyAssigned })
    }
  }

  // Serials out at a repair vendor can't be assigned / shipped until received back.
  const repairBlocked = await repairLockGuard(prisma, resolvedSerials.map(r => r.serialId))
  if (repairBlocked) return repairBlocked

  // ── Build sale notes with all available context ──────────────────────────
  const label = order.label
  const isBM = order.orderSource === 'backmarket'
  const noteParts = [isBM ? `BackMarket Order ${order.amazonOrderId}` : `Amazon Order ${order.amazonOrderId}`]
  if (order.shipToName) noteParts.push(`Buyer: ${order.shipToName}`)
  if (label?.carrier) noteParts.push(`Carrier: ${label.carrier}`)
  if (label?.serviceCode) noteParts.push(`Service: ${label.serviceCode}`)
  if (label?.trackingNumber) noteParts.push(`Tracking: ${label.trackingNumber}`)
  if (label?.shipmentCost) noteParts.push(`Cost: $${Number(label.shipmentCost).toFixed(2)}`)
  const saleNotes = noteParts.join(' · ')

  // ── Group serials by orderItemId for bmSerials update ──────────────────
  const serialsByItem = new Map<string, string[]>()
  for (const r of resolvedSerials) {
    const arr = serialsByItem.get(r.orderItemId) ?? []
    arr.push(r.serialNumber)
    serialsByItem.set(r.orderItemId, arr)
  }

  // ── Reservation shift: marketplace decrements InventoryItem.qty at the reserved
  //    location, so to make the reservation follow the assigned serials we release
  //    the qty at the old reservation locations and re-apply it at the serials'
  //    actual locations (keeps per-location on-hand correct). ──────────────────
  const oldReservations = await prisma.orderInventoryReservation.findMany({
    where: { orderId: params.orderId },
    select: { productId: true, gradeId: true, locationId: true, qtyReserved: true },
  })
  const serialMetaRows = await prisma.inventorySerial.findMany({
    where: { id: { in: resolvedSerials.map(r => r.serialId) } },
    select: { id: true, productId: true, gradeId: true, locationId: true },
  })
  const serialMeta = new Map(serialMetaRows.map(m => [m.id, m]))
  const newResGroups = new Map<string, { orderItemId: string; productId: string; gradeId: string | null; locationId: string; qty: number }>()
  for (const r of resolvedSerials) {
    const meta = serialMeta.get(r.serialId); if (!meta) continue
    const key = `${r.orderItemId}|${meta.productId}|${meta.gradeId ?? 'null'}|${meta.locationId}`
    const g = newResGroups.get(key)
    if (g) g.qty++
    else newResGroups.set(key, { orderItemId: r.orderItemId, productId: meta.productId, gradeId: meta.gradeId, locationId: meta.locationId, qty: 1 })
  }

  // ── Apply all changes in a transaction ────────────────────────────────────
  const isShipping = order.workflowStatus === 'AWAITING_VERIFICATION'

  await prisma.$transaction(async tx => {
    for (const r of resolvedSerials) {
      const serial = await tx.inventorySerial.findUnique({
        where: { id: r.serialId },
        select: { locationId: true },
      })

      // Only mark SOLD when actually shipping; otherwise stays IN_STOCK
      if (isShipping) {
        await tx.inventorySerial.update({
          where: { id: r.serialId },
          data:  { status: 'OUT_OF_STOCK' },
        })
      }

      // Skip creating assignment if serial is already assigned to this order
      if (!r.alreadyAssigned) {
        await tx.orderSerialAssignment.create({
          data: {
            orderId:           params.orderId,
            orderItemId:       r.orderItemId,
            inventorySerialId: r.serialId,
          },
        })
      }

      await tx.serialHistory.create({
        data: {
          inventorySerialId: r.serialId,
          eventType:         isShipping ? 'SALE' : 'ASSIGNED',
          orderId:           params.orderId,
          locationId:        serial?.locationId ?? null,
          userId:            user.dbId,
          notes:             isShipping ? saleNotes : `Assigned to order ${order.amazonOrderId}`,
        },
      })
    }

    if (isBM) {
      for (const [orderItemId, serials] of Array.from(serialsByItem.entries())) {
        await tx.orderItem.update({
          where: { id: orderItemId },
          data:  { bmSerials: serials },
        })
      }
    }

    // Shift the hard inventory decrement to follow the serials: release the qty at
    // the old reservation locations, then re-apply it at the serials' locations.
    for (const res of oldReservations) await adjustQty(tx, res.productId, res.gradeId, res.locationId, res.qtyReserved)
    for (const g of Array.from(newResGroups.values())) await adjustQty(tx, g.productId, g.gradeId, g.locationId, -g.qty)

    await tx.orderInventoryReservation.deleteMany({ where: { orderId: params.orderId } })
    if (isShipping) {
      await tx.order.update({
        where: { id: params.orderId },
        data:  { workflowStatus: 'SHIPPED', shippedAt: new Date() },
      })
    } else {
      // Still PROCESSING — keep it reserved, but now at the serials' actual locations.
      await tx.orderInventoryReservation.createMany({
        data: Array.from(newResGroups.values()).map(g => ({
          orderId: params.orderId, orderItemId: g.orderItemId, productId: g.productId, locationId: g.locationId, gradeId: g.gradeId, qtyReserved: g.qty,
        })),
      })
    }
  })

  // ── BackMarket: push tracking + serial to BackMarket API (non-blocking) ──
  // Only push when actually shipping (from AWAITING_VERIFICATION)
  if (isBM && label?.trackingNumber && order.workflowStatus === 'AWAITING_VERIFICATION') {
    shipToBackMarket(order.amazonOrderId, order.items, label, serialsByItem).catch(err => {
      console.error('[serialize] BackMarket ship failed (non-blocking):', err)
    })
  }

  return NextResponse.json({ success: true })
}

/** Map ShipStation carrier codes to clean names BackMarket recognizes */
const CARRIER_NAME_MAP: Record<string, string> = {
  stamps_com: 'USPS', usps: 'USPS', ups: 'UPS', ups_walleted: 'UPS',
  fedex: 'FedEx', fedex_direct: 'FedEx', dhl_express: 'DHL', dhl_ecommerce: 'DHL', ontrac: 'OnTrac',
}

async function shipToBackMarket(
  bmOrderId: string,
  items: { id: string; sellerSku: string | null }[],
  label: { trackingNumber: string; carrier: string | null },
  serialsByItem: Map<string, string[]>,
) {
  const credential = await prisma.backMarketCredential.findFirst({
    where: { isActive: true },
    select: { apiKeyEnc: true },
  })
  if (!credential) {
    console.warn('[serialize] No BM credentials — skipping BackMarket ship')
    return
  }

  const client = new BackMarketClient(decrypt(credential.apiKeyEnc))
  const shipper = label.carrier
    ? (CARRIER_NAME_MAP[label.carrier.toLowerCase()] ?? label.carrier)
    : undefined

  // Per BM support (April 2026):
  // - Use serial_number (not imei) for non-smartphone products
  // - Use new_state: 1
  // - Include serial + tracking in ONE call to /ws/orders/{order_id}
  for (const item of items) {
    if (!item.sellerSku) continue
    const serialNumber = (serialsByItem.get(item.id) ?? []).join(',')

    console.log('[serialize→bm-ship] order=%s sku=%s tracking=%s shipper=%s serial_number=%s',
      bmOrderId, item.sellerSku, label.trackingNumber, shipper, serialNumber)

    const response = await client.post(`/orders/${bmOrderId}`, {
      order_id:        bmOrderId,
      new_state:       3,
      sku:             item.sellerSku,
      tracking_number: label.trackingNumber,
      ...(shipper ? { shipper } : {}),
      ...(serialNumber ? { serial_number: serialNumber } : {}),
    })
    console.log('[serialize→bm-ship] response:', JSON.stringify(response))
  }
}
