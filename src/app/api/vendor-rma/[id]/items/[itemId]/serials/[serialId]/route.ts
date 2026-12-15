import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string; itemId: string; serialId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // A serial can only be removed when it isn't scanned out and its RMA is still
  // modifiable (AWAITING_VENDOR_APPROVAL) — approved/shipped/credited are locked.
  const link = await prisma.vendorRMASerial.findUnique({
    where: { id: params.serialId },
    include: { rmaItem: { include: { rma: { select: { status: true, rmaNumber: true } } } } },
  })
  if (!link) return NextResponse.json({ error: 'Serial not found' }, { status: 404 })
  if (link.scannedOutAt) {
    return NextResponse.json({ error: 'Serial is already scanned out — unscan it first to remove.' }, { status: 409 })
  }
  if (link.rmaItem.rma.status !== 'AWAITING_VENDOR_APPROVAL') {
    return NextResponse.json(
      { error: `${link.rmaItem.rma.rmaNumber} is ${link.rmaItem.rma.status.replace(/_/g, ' ').toLowerCase()} — revert it to Awaiting Vendor Approval to modify.` },
      { status: 409 },
    )
  }

  await prisma.vendorRMASerial.delete({ where: { id: params.serialId } })

  // Update item quantity to match remaining serial count
  const count = await prisma.vendorRMASerial.count({ where: { rmaItemId: params.itemId } })
  await prisma.vendorRMAItem.update({ where: { id: params.itemId }, data: { quantity: count } })

  return NextResponse.json({ ok: true })
}
