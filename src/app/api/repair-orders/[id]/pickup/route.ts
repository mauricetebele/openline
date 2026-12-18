/**
 * POST   /api/repair-orders/[id]/pickup  { date: 'YYYY-MM-DD' }
 *   Record that the repair vendor PICKED UP this order's units (instead of us
 *   shipping them with an outbound label). Counts exactly like a ship-out:
 *     - DRAFT → SHIPPED_OUT (same cross-order repair-vendor lock check as the
 *       status change / outbound label paths),
 *     - units move into the vendor's mapped in-repair location and a
 *       REPAIR_SHIPPED history event is logged ("Picked up by repair vendor …"),
 *     - the units are then repair-vendor locked until received back.
 *   On an order that is already out and already marked picked up, this only
 *   corrects the pickup date.
 *
 * DELETE /api/repair-orders/[id]/pickup
 *   Undo the pickup — mirrors voiding the outbound label: clears the pickup and
 *   reverts SHIPPED_OUT / AT_VENDOR back to DRAFT (which lifts the lock).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { recordRepairShipment, parsePickupDate, formatPickupDate } from '@/lib/repair-location'
import { findRepairLocksForOrderItems, repairLockResponse, REPAIR_LOCK_ORDER_STATUSES } from '@/lib/repair-lock'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const b = await req.json().catch(() => ({}))
  const date = parsePickupDate(b?.date)
  if (!date) return NextResponse.json({ error: 'Enter a valid pickup date' }, { status: 400 })
  // Allow "today" in any US time zone, but not a future day.
  if (date.getTime() > Date.now() + 36 * 3600_000) {
    return NextResponse.json({ error: 'Pickup date cannot be in the future' }, { status: 400 })
  }

  const order = await prisma.repairOrder.findUnique({
    where: { id: params.id },
    select: { id: true, status: true, outboundTracking: true, outboundPickedUpAt: true, _count: { select: { items: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Repair order not found' }, { status: 404 })
  if (order.outboundTracking) {
    return NextResponse.json({ error: 'This order already has an outbound label. Void the label first to record a vendor pickup instead.' }, { status: 409 })
  }
  if (order.status === 'CANCELLED') {
    return NextResponse.json({ error: 'This repair order is cancelled.' }, { status: 409 })
  }
  if (order._count.items === 0) {
    return NextResponse.json({ error: 'Add units to the order before recording a pickup.' }, { status: 400 })
  }

  const alreadyOut = REPAIR_LOCK_ORDER_STATUSES.includes(order.status)

  // Date correction only — the pickup was already recorded and the units moved.
  if (alreadyOut && order.outboundPickedUpAt) {
    await prisma.repairOrder.update({ where: { id: params.id }, data: { outboundPickedUpAt: date } })
    return NextResponse.json({ ok: true, outboundPickedUpAt: date.toISOString(), corrected: true })
  }

  // Sending the order out: refuse if any unit is already out on another repair order.
  if (!alreadyOut) {
    const locks = await findRepairLocksForOrderItems(prisma, params.id)
    if (locks.size > 0) return repairLockResponse(locks)
  }

  await prisma.repairOrder.update({
    where: { id: params.id },
    data: { outboundPickedUpAt: date, ...(alreadyOut ? {} : { status: 'SHIPPED_OUT' as const }) },
  })

  // Move units into the vendor's in-repair location + log history. Best-effort,
  // same as the outbound label path.
  let relocation: { moved: number; logged: number; locationName: string | null } | null = null
  try { relocation = await recordRepairShipment(params.id, 'outbound', user.dbId) }
  catch (e) { console.error('[repair-pickup] record repair shipment failed', e) }

  return NextResponse.json({
    ok: true,
    outboundPickedUpAt: date.toISOString(),
    ...(relocation && (relocation.moved > 0 || relocation.logged > 0) ? { relocation } : {}),
  })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.repairOrder.findUnique({
    where: { id: params.id },
    select: {
      status: true, orderNumber: true, outboundPickedUpAt: true,
      vendor: { select: { companyName: true } },
      items: { where: { receivedAt: null }, select: { inventorySerial: { select: { id: true, locationId: true } } } },
    },
  })
  if (!order) return NextResponse.json({ error: 'Repair order not found' }, { status: 404 })
  if (!order.outboundPickedUpAt) return NextResponse.json({ error: 'No vendor pickup recorded on this order' }, { status: 400 })

  const revert = order.status === 'SHIPPED_OUT' || order.status === 'AT_VENDOR'
  await prisma.$transaction(async (tx) => {
    await tx.repairOrder.update({
      where: { id: params.id },
      data: { outboundPickedUpAt: null, ...(revert ? { status: 'DRAFT' as const } : {}) },
    })
    if (order.items.length > 0) {
      const notes = `Vendor pickup undone for RO-${order.orderNumber} (${order.vendor.companyName}, was ${formatPickupDate(order.outboundPickedUpAt!)})`
      await tx.serialHistory.createMany({
        data: order.items.map(i => ({
          inventorySerialId: i.inventorySerial.id,
          eventType: 'NOTE_ADDED' as const,
          locationId: i.inventorySerial.locationId,
          ...(user.dbId ? { userId: user.dbId } : {}),
          notes,
        })),
      })
    }
  })

  return NextResponse.json({ ok: true, status: revert ? 'DRAFT' : order.status })
}
