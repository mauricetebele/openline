import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { findRepairLocks, type RepairLock } from '@/lib/repair-lock'

// Shared include for a full serial lookup (product, grade, location, history, and the
// receipt→PO line used to resolve landed unit cost).
const fullInclude = {
  product:  { select: { id: true, description: true, sku: true, kitInstruction: { select: { instructions: true } } } },
  grade:    { select: { id: true, grade: true } },
  location: { include: { warehouse: { select: { name: true } } } },
  receiptLine: { select: { purchaseOrderLine: { select: { unitCost: true, costCode: { select: { amount: true } } } } } },
  history: {
    include: {
      receipt:       { select: { id: true, receivedAt: true } },
      purchaseOrder: { select: { id: true, poNumber: true, vendor: { select: { name: true } } } },
      order:         { select: { id: true, olmNumber: true, amazonOrderId: true, orderSource: true, shipToName: true, shipToCity: true, shipToState: true, orderTotal: true, currency: true, label: { select: { trackingNumber: true, carrier: true, serviceCode: true, shipmentCost: true } } } },
      salesOrder:    { select: { id: true, orderNumber: true, shipCarrier: true, shipTracking: true, shippingCost: true, total: true, customer: { select: { companyName: true } } } },
      location:      { select: { name: true, warehouse: { select: { name: true } } } },
      fromLocation:  { select: { name: true, warehouse: { select: { name: true } } } },
      fromProduct:   { select: { id: true, description: true, sku: true } },
      toProduct:     { select: { id: true, description: true, sku: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.InventorySerialInclude

/** Unit cost of the serial: PO-line unit cost (fallback to the serial's own
 *  unitCost). Cost-code amount is intentionally NOT included. Returns null when
 *  no cost is known. */
async function fetchFullWithCost(id: string) {
  const full = await prisma.inventorySerial.findUnique({ where: { id }, include: fullInclude })
  if (!full) return null
  const pol = full.receiptLine?.purchaseOrderLine
  const base = pol?.unitCost != null ? Number(pol.unitCost)
    : full.unitCost != null ? Number(full.unitCost)
    : null
  const unitCost = base != null ? Math.round(base * 100) / 100 : null
  const lock = (await findRepairLocks(prisma, [full.id])).get(full.id)
  return { ...full, unitCost, repairLock: toLockInfo(lock) }
}

/** At the repair vendor, not yet received back through its repair order
 *  (src/lib/repair-lock.ts). Drives the blue "At Repair Vendor" badge. */
function toLockInfo(lock: RepairLock | undefined) {
  return lock
    ? { repairOrderId: lock.repairOrderId, orderNumber: lock.orderNumber, vendorName: lock.vendorName }
    : null
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const sn = req.nextUrl.searchParams.get('sn')?.trim()
  if (!sn) return NextResponse.json({ error: 'Serial number is required' }, { status: 400 })

  // A query entered as "TRG-XXXXX" is an explicit TRG ID lookup: strip the
  // "TRG-" prefix and match only against stored TRG IDs. Otherwise match on
  // serial number OR TRG ID.
  const TRG_PREFIX = /^trg-/i
  const isTrg = TRG_PREFIX.test(sn)
  const term = isTrg ? sn.replace(TRG_PREFIX, '') : sn
  const exactWhere = isTrg
    ? { trgId: { equals: term, mode: 'insensitive' as const } }
    : { OR: [
        { serialNumber: { equals: term, mode: 'insensitive' as const } },
        { trgId: { equals: term, mode: 'insensitive' as const } },
      ] }
  const partialWhere = isTrg
    ? { trgId: { contains: term, mode: 'insensitive' as const } }
    : { OR: [
        { serialNumber: { contains: term, mode: 'insensitive' as const } },
        { trgId: { contains: term, mode: 'insensitive' as const } },
      ] }

  try {
    // Check for exact match first, then fall back to partial (contains)
    const serial = await prisma.inventorySerial.findFirst({
      where: exactWhere,
      select: { id: true },
    })

    if (serial) {
      return NextResponse.json(await fetchFullWithCost(serial.id))
    }

    // Partial match — return list of matching serials (no history, lightweight)
    const matches = await prisma.inventorySerial.findMany({
      where: partialWhere,
      take: 50,
      orderBy: { serialNumber: 'asc' },
      include: {
        product:  { select: { id: true, description: true, sku: true, kitInstruction: { select: { instructions: true } } } },
        grade:    { select: { id: true, grade: true } },
        location: { include: { warehouse: { select: { name: true } } } },
      },
    })

    if (matches.length === 0) {
      return NextResponse.json({ error: `No serial numbers matching "${sn}"` }, { status: 404 })
    }

    if (matches.length === 1) {
      return NextResponse.json(await fetchFullWithCost(matches[0].id))
    }

    // Multiple partial matches — return lightweight list
    const locks = await findRepairLocks(prisma, matches.map(m => m.id))
    return NextResponse.json({ matches: matches.map(m => ({ ...m, repairLock: toLockInfo(locks.get(m.id)) })) })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown error'
    console.error('[serials/lookup] Prisma error:', msg)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
