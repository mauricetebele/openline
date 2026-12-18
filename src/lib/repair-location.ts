/**
 * Repair-order ↔ inventory wiring + repair activity history.
 *
 * recordRepairShipment() is called when a repair order ships out to its vendor or
 * comes back, and does two things:
 *   - OUTBOUND: move each unit's serial into the vendor's mapped repair location
 *     (RepairVendor.repairLocationId) so inventory shows it "In Repair" at that
 *     vendor, AND log a REPAIR_SHIPPED serial-history event.
 *   - INBOUND:  log a REPAIR_RETURNED serial-history event for each unit.
 * Both directions therefore leave a history trail of the repair activity.
 * A vendor PICKUP (RepairOrder.outboundPickedUpAt) is an outbound send-out too —
 * same move + REPAIR_SHIPPED event, with a "Picked up by repair vendor …" note.
 */
import { prisma } from '@/lib/prisma'
import { moveSerialsToLocation } from '@/lib/inventory-move'

/**
 * Pickup dates are calendar days stored at 12:00 UTC (see parsePickupDate), so
 * always format them in UTC to avoid shifting a day in US time zones.
 */
export function formatPickupDate(d: Date | string, style: 'short' | 'long' = 'short'): string {
  return new Date(d).toLocaleDateString('en-US', style === 'long'
    ? { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }
    : { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' })
}

/** 'YYYY-MM-DD' → Date at 12:00 UTC of that day; null if invalid. */
export function parsePickupDate(v: unknown): Date | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T12:00:00.000Z`)
  return isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : d
}

export interface RepairShipmentResult { moved: number; logged: number; locationName: string | null }

export async function recordRepairShipment(
  orderId: string,
  direction: 'outbound' | 'inbound',
  userId: string | null,
): Promise<RepairShipmentResult> {
  const order = await prisma.repairOrder.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true,
      outboundCarrier: true, outboundTracking: true, outboundPickedUpAt: true,
      inboundCarrier: true, inboundTracking: true,
      vendor: { select: { companyName: true, repairLocationId: true, repairLocation: { select: { name: true } } } },
      // Only units not yet received back — a re-ship / relocate must never drag a
      // unit that's already been received (through the receive-units flow) back
      // out to the vendor location.
      items: {
        where: { receivedAt: null },
        select: { inventorySerial: { select: { id: true, productId: true, locationId: true, gradeId: true } } },
      },
    },
  })
  if (!order) return { moved: 0, logged: 0, locationName: null }

  const serials = order.items.map(i => i.inventorySerial)
  const locationName = order.vendor.repairLocation?.name ?? null
  if (serials.length === 0) return { moved: 0, logged: 0, locationName }

  const tail = (carrier: string | null, tracking: string | null) =>
    carrier || tracking ? ` — ${[carrier, tracking].filter(Boolean).join(' ')}` : ''

  // ── Inbound: log the return, no location change (destination is decided at
  // receiving). ────────────────────────────────────────────────────────────────
  if (direction === 'inbound') {
    const notes = `Returned from repair vendor ${order.vendor.companyName} (RO-${order.orderNumber})${tail(order.inboundCarrier, order.inboundTracking)}`
    await prisma.serialHistory.createMany({
      data: serials.map(s => ({
        inventorySerialId: s.id,
        eventType: 'REPAIR_RETURNED' as const,
        locationId: s.locationId,
        ...(userId ? { userId } : {}),
        notes,
      })),
    })
    return { moved: 0, logged: serials.length, locationName }
  }

  // ── Outbound: move into the vendor's repair location (if mapped) + log. ───────
  // A vendor pickup counts exactly like a shipment (same move / event type /
  // lock); only the history note differs.
  const notes = order.outboundPickedUpAt
    ? `Picked up by repair vendor ${order.vendor.companyName} (RO-${order.orderNumber}) on ${formatPickupDate(order.outboundPickedUpAt)}`
    : `Shipped to repair vendor ${order.vendor.companyName} (RO-${order.orderNumber})${tail(order.outboundCarrier, order.outboundTracking)}`
  const destId = order.vendor.repairLocationId

  const { moved, logged } = await prisma.$transaction(async (tx) => {
    if (destId) {
      // moveSerialsToLocation moves + writes a REPAIR_SHIPPED event for each serial
      // that actually moved; serials already there are left alone (idempotent).
      // This order's own units are exempt from the repair-vendor lock (they're
      // the ones being shipped); units locked on a DIFFERENT open repair order
      // still throw RepairLockError.
      const m = await moveSerialsToLocation(tx, serials, destId, userId, notes, 'REPAIR_SHIPPED', { ignoreRepairOrderId: orderId })
      return { moved: m, logged: m }
    }
    // No mapped location — still record the repair shipment activity in place.
    await tx.serialHistory.createMany({
      data: serials.map(s => ({
        inventorySerialId: s.id,
        eventType: 'REPAIR_SHIPPED' as const,
        locationId: s.locationId,
        ...(userId ? { userId } : {}),
        notes,
      })),
    })
    return { moved: 0, logged: serials.length }
  }, { timeout: 60_000 })

  return { moved, logged, locationName }
}
