/**
 * POST /api/returns/needs-label/[id]/tracking
 * Refresh live UPS status for a seller-generated return label. Reuses
 * getCarrierStatus() from src/lib/ups-tracking.ts and stores the last status.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { refreshSellerReturnTracking } from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

export async function POST(
  _req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const result = await refreshSellerReturnTracking(params.id)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.httpStatus })

  return NextResponse.json({
    ok: true,
    returnId: params.id,
    trackingNumber: result.trackingNumber,
    sellerReturnTrackingStatus: result.sellerReturnTrackingStatus,
    sellerReturnTrackingCheckedAt: result.sellerReturnTrackingCheckedAt,
  })
}
