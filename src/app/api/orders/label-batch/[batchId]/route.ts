/**
 * GET /api/orders/label-batch/[batchId]
 * Returns the current status of a label batch job.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { reapStuckLabelBatches } from '@/lib/label-batch'

export const dynamic = 'force-dynamic'

export async function GET(
  _req: NextRequest,
  { params }: { params: { batchId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Force-fail only genuinely-stalled batches (no progress for 20 min); active
  // ones keep running via server-side resume. Done before reading so the
  // response reflects the post-reap state.
  await reapStuckLabelBatches()

  const batch = await prisma.labelBatch.findUnique({
    where: { id: params.batchId },
    include: {
      items: {
        include: {
          order: { select: { amazonOrderId: true, olmNumber: true, shipToName: true, shipToCity: true, shipToState: true, presetRateService: true, presetRateCarrier: true, label: { select: { trackingNumber: true } } } },
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  })

  if (!batch) return NextResponse.json({ error: 'Batch not found' }, { status: 404 })

  return NextResponse.json({
    id:          batch.id,
    status:      batch.status,
    isTest:      batch.isTest,
    totalOrders: batch.totalOrders,
    completed:   batch.completed,
    failed:      batch.failed,
    completedAt: batch.completedAt,
    items:       batch.items.map(item => ({
      id:      item.id,
      orderId: item.orderId,
      status:  item.status,
      error:   item.error,
      order:   { amazonOrderId: item.order.amazonOrderId, olmNumber: item.order.olmNumber, shipToName: item.order.shipToName, shipToCity: item.order.shipToCity, shipToState: item.order.shipToState, presetRateService: item.order.presetRateService, presetRateCarrier: item.order.presetRateCarrier, trackingNumber: item.order.label?.trackingNumber ?? null },
    })),
  })
}
