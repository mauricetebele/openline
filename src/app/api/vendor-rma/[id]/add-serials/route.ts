/**
 * POST /api/vendor-rma/[id]/add-serials
 * Add units (by serial number, e.g. from the Serial Search results) to an
 * existing vendor RMA. The RMA must be modifiable (AWAITING_VENDOR_APPROVAL);
 * approved/shipped/credited RMAs are locked. Each serial is grouped into the
 * RMA item for its product (created if missing). Serials already on an active
 * (not-scanned-out) RMA are skipped.
 *
 * Body: { serialNumbers: string[] }
 * 200 { added, skipped: [{ serialNumber, reason }] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { findRepairLocksBySerialNumber, repairLockMessage } from '@/lib/repair-lock'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const serialNumbers: string[] = Array.isArray(body.serialNumbers)
    ? [...new Set(body.serialNumbers.map((s: unknown) => String(s).trim()).filter(Boolean))]
    : []
  if (serialNumbers.length === 0) {
    return NextResponse.json({ error: 'serialNumbers is required' }, { status: 400 })
  }

  const rma = await prisma.vendorRMA.findUnique({
    where: { id: params.id },
    include: { items: { select: { id: true, productId: true } } },
  })
  if (!rma) return NextResponse.json({ error: 'Vendor RMA not found' }, { status: 404 })
  if (rma.status !== 'AWAITING_VENDOR_APPROVAL') {
    return NextResponse.json(
      { error: `${rma.rmaNumber} is ${rma.status.replace(/_/g, ' ').toLowerCase()} — revert it to Awaiting Vendor Approval to modify.` },
      { status: 409 },
    )
  }

  // Map productId → existing itemId (lazily create items as needed).
  const itemByProduct = new Map<string, string>()
  for (const it of rma.items) itemByProduct.set(it.productId, it.id)

  const skipped: { serialNumber: string; reason: string }[] = []
  let added = 0

  // Serials out at a repair vendor can't be put on a vendor RMA until received back.
  const repairLocks = await findRepairLocksBySerialNumber(prisma, serialNumbers)

  for (const sn of serialNumbers) {
    // Resolve the serial to a product (prefer the in-stock record).
    const inv = await prisma.inventorySerial.findFirst({
      where: { serialNumber: sn },
      orderBy: { status: 'asc' }, // IN_STOCK sorts before OUT_OF_STOCK
      select: { productId: true },
    })
    if (!inv) { skipped.push({ serialNumber: sn, reason: 'Not found in inventory' }); continue }
    { const lock = repairLocks.get(sn.toUpperCase()); if (lock) { skipped.push({ serialNumber: sn, reason: repairLockMessage(lock) }); continue } }

    // Already on an active (not scanned-out) RMA?
    const onActive = await prisma.vendorRMASerial.findFirst({
      where: { serialNumber: sn, scannedOutAt: null },
      include: { rmaItem: { include: { rma: { select: { rmaNumber: true } } } } },
    })
    if (onActive) { skipped.push({ serialNumber: sn, reason: `Already on ${onActive.rmaItem.rma.rmaNumber}` }); continue }

    // Find or create the RMA item for this product.
    let itemId = itemByProduct.get(inv.productId)
    if (!itemId) {
      const item = await prisma.vendorRMAItem.create({
        data: { rmaId: rma.id, productId: inv.productId, quantity: 0 },
      })
      itemId = item.id
      itemByProduct.set(inv.productId, itemId)
    }

    await prisma.vendorRMASerial.create({ data: { rmaItemId: itemId, serialNumber: sn } })
    added++
  }

  // Re-sync item quantities to their serial counts.
  for (const itemId of itemByProduct.values()) {
    const count = await prisma.vendorRMASerial.count({ where: { rmaItemId: itemId } })
    await prisma.vendorRMAItem.update({ where: { id: itemId }, data: { quantity: count } })
  }

  return NextResponse.json({ added, skipped })
}
