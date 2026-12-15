/**
 * POST /api/vendor-rma/remove-serials
 * Remove units (by serial number, e.g. from the Serial Search results) from the
 * vendor RMA they're currently on. A serial can only be removed when:
 *   - it is NOT yet scanned out, and
 *   - its RMA is modifiable (AWAITING_VENDOR_APPROVAL) — approved/shipped/
 *     credited RMAs are locked.
 * Serials not meeting these are skipped with a reason.
 *
 * Body: { serialNumbers: string[] }
 * 200 { removed, skipped: [{ serialNumber, reason }] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const serialNumbers: string[] = Array.isArray(body.serialNumbers)
    ? [...new Set(body.serialNumbers.map((s: unknown) => String(s).trim()).filter(Boolean))]
    : []
  if (serialNumbers.length === 0) {
    return NextResponse.json({ error: 'serialNumbers is required' }, { status: 400 })
  }

  const skipped: { serialNumber: string; reason: string }[] = []
  const affectedItemIds = new Set<string>()
  let removed = 0

  for (const sn of serialNumbers) {
    // The serial's active (not scanned-out) RMA membership.
    const link = await prisma.vendorRMASerial.findFirst({
      where: { serialNumber: sn, scannedOutAt: null },
      include: { rmaItem: { include: { rma: { select: { rmaNumber: true, status: true } } } } },
    })
    if (!link) { skipped.push({ serialNumber: sn, reason: 'Not on an active vendor RMA' }); continue }

    const rma = link.rmaItem.rma
    if (rma.status !== 'AWAITING_VENDOR_APPROVAL') {
      skipped.push({ serialNumber: sn, reason: `${rma.rmaNumber} is ${rma.status.replace(/_/g, ' ').toLowerCase()} — revert to Awaiting Vendor Approval first` })
      continue
    }

    await prisma.vendorRMASerial.delete({ where: { id: link.id } })
    affectedItemIds.add(link.rmaItemId)
    removed++
  }

  // Re-sync item quantities; drop items left with no serials.
  for (const itemId of affectedItemIds) {
    const count = await prisma.vendorRMASerial.count({ where: { rmaItemId: itemId } })
    if (count === 0) {
      await prisma.vendorRMAItem.delete({ where: { id: itemId } }).catch(() => {})
    } else {
      await prisma.vendorRMAItem.update({ where: { id: itemId }, data: { quantity: count } })
    }
  }

  return NextResponse.json({ removed, skipped })
}
