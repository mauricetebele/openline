/**
 * GET /api/orders/label-batch/active-count
 * Lightweight count of actively-processing (PENDING/RUNNING) label batches —
 * used for the "Shipping Batches" tab badge. No reaping/side-effects so it's
 * cheap enough to poll frequently.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const active = await prisma.labelBatch.count({
    where: { status: { in: ['PENDING', 'RUNNING'] } },
  })
  return NextResponse.json({ active })
}
