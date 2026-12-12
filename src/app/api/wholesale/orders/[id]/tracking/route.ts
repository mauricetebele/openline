/**
 * GET /api/wholesale/orders/[id]/tracking
 * Returns live carrier tracking status for the order's tracking number.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { getCarrierStatus } from '@/lib/ups-tracking'
import { detectCarrier, trackingUrl } from '@/lib/tracking-utils'

export const dynamic = 'force-dynamic'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.salesOrder.findUnique({
    where: { id: params.id },
    select: { shipTracking: true, shipCarrier: true },
  })
  if (!order) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Optional ?tracking=<n> to check a specific piece (box) of a multi-piece
  // shipment; defaults to the order's master tracking. The requested number must
  // belong to this order (master, or one of its non-voided WHOLESALE labels).
  const requested = req.nextUrl.searchParams.get('tracking')?.trim()
  let trackingNumber = order.shipTracking
  if (requested) {
    const labels = await prisma.returnLabel.findMany({
      where: { salesOrderId: params.id, labelType: 'WHOLESALE', voided: false },
      select: { trackingNumber: true },
    })
    const valid = new Set([order.shipTracking, ...labels.map(l => l.trackingNumber)].filter(Boolean) as string[])
    if (!valid.has(requested)) {
      return NextResponse.json({ error: 'Tracking number is not on this order' }, { status: 400 })
    }
    trackingNumber = requested
  }

  if (!trackingNumber) {
    return NextResponse.json({ error: 'No tracking number on this order' }, { status: 400 })
  }

  const carrier = detectCarrier(trackingNumber)
  const url = trackingUrl(trackingNumber)

  try {
    const result = await getCarrierStatus(trackingNumber)
    return NextResponse.json({
      carrier,
      trackingNumber,
      trackingUrl: url,
      status: result.status,
      deliveredAt: result.deliveredAt?.toISOString() ?? null,
      estimatedDelivery: result.estimatedDelivery?.toISOString() ?? null,
    })
  } catch (e: unknown) {
    // If API call fails, still return the tracking URL so user can check manually
    return NextResponse.json({
      carrier,
      trackingNumber,
      trackingUrl: url,
      status: null,
      error: e instanceof Error ? e.message : 'Failed to fetch tracking status',
      deliveredAt: null,
      estimatedDelivery: null,
    })
  }
}
