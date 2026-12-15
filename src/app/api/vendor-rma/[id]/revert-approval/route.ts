/**
 * POST /api/vendor-rma/[id]/revert-approval
 * Revert an APPROVED_TO_RETURN (approved but not yet shipped) vendor RMA back to
 * AWAITING_VENDOR_APPROVAL so its units can be modified again. Clears the vendor
 * approval number. Only valid from APPROVED_TO_RETURN — shipped/credited RMAs
 * can't be reverted (inventory has already moved).
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'

export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const rma = await prisma.vendorRMA.findUnique({ where: { id: params.id }, select: { status: true, rmaNumber: true } })
  if (!rma) return NextResponse.json({ error: 'Vendor RMA not found' }, { status: 404 })
  if (rma.status !== 'APPROVED_TO_RETURN') {
    return NextResponse.json(
      { error: `Only an approved (not shipped) RMA can be reverted — ${rma.rmaNumber} is ${rma.status.replace(/_/g, ' ').toLowerCase()}.` },
      { status: 409 },
    )
  }

  const updated = await prisma.vendorRMA.update({
    where: { id: params.id },
    data: { status: 'AWAITING_VENDOR_APPROVAL', vendorApprovalNumber: null },
    include: {
      vendor: { select: { id: true, vendorNumber: true, name: true } },
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          product: { select: { id: true, sku: true, description: true, isSerializable: true } },
          serials: { orderBy: { createdAt: 'asc' } },
        },
      },
    },
  })
  return NextResponse.json(updated)
}
