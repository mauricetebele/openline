/**
 * GET /api/returns/needs-label/[id]
 * Draft data for the Generate & upload label modal: buyer address, warehouse
 * destination (from the existing UPS return-label feature), services, and any
 * label already generated for this return.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { UPS_SERVICES } from '@/lib/ups-tracking'
import {
  lookupBuyerAddress,
  serializeNeedsLabelStatus,
  warehouseReturnAddress,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const row = await prisma.mFNReturn.findUnique({
    where: { id: params.id },
    select: {
      id: true, orderId: true, rmaId: true, sku: true, title: true,
      trackingNumber: true, sellerReturnLabelId: true,
    },
  })
  if (!row) return NextResponse.json({ error: 'Return not found' }, { status: 404 })

  const [buyer, status] = await Promise.all([
    lookupBuyerAddress(row.orderId),
    serializeNeedsLabelStatus(row.id),
  ])

  return NextResponse.json({
    return: {
      id: row.id,
      orderId: row.orderId,
      rmaId: row.rmaId,
      sku: row.sku,
      title: row.title,
    },
    buyer: buyer ?? {
      amazonOrderId: row.orderId,
      name: '', address1: '', address2: '', city: '', state: '', postal: '', country: 'US',
    },
    buyerFound: Boolean(buyer?.address1 && buyer.city && buyer.state && buyer.postal),
    warehouse: warehouseReturnAddress(),
    services: UPS_SERVICES,
    labelStatus: status?.status ?? 'needs_label',
    trackingNumber: status?.row.sellerReturnTracking ?? row.trackingNumber,
    noriStatus: status?.nori?.status ?? null,
    noriResult: status?.nori?.result ?? null,
  })
}
