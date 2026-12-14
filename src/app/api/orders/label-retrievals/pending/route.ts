/**
 * GET /api/orders/label-retrievals/pending
 * Amazon order ids with a still-pending Nori 'retrieve_labels' request (last 20
 * min) — used to spin the grid's Labels button while a retrieval is in flight.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const rows = await prisma.noriRequest.findMany({
    where: {
      action: 'retrieve_labels',
      status: 'pending',
      orderId: { not: null },
      createdAt: { gte: new Date(Date.now() - 20 * 60_000) },
    },
    select: { orderId: true },
    distinct: ['orderId'],
  })
  return NextResponse.json({ pending: rows.map(r => r.orderId).filter(Boolean) })
}
