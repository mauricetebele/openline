/**
 * GET /api/returns/needs-label
 * MFN returns that are auto-authorized but still need a seller-provided return
 * label (labelType = AmazonUnPaidLabel, labelPaidBy = Seller, no tracking yet).
 * If we don't upload a label, Amazon may issue a returnless refund.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const [returns, lastJob] = await Promise.all([
    prisma.mFNReturn.findMany({
      where: {
        labelType: 'AmazonUnPaidLabel',
        labelPaidBy: 'Seller',
        trackingNumber: null,
        refundedAmount: null,
        threatArchivedAt: null,
      },
      orderBy: { returnDate: 'desc' },
      select: {
        id: true, orderId: true, rmaId: true, asin: true, sku: true, title: true,
        quantity: true, returnReason: true, returnStatus: true, resolution: true,
        returnDate: true, returnValue: true, currency: true, updatedAt: true,
      },
      take: 2000,
    }),
    prisma.mFNReturnSyncJob.findFirst({
      orderBy: { startedAt: 'desc' },
      select: { status: true, startedAt: true, completedAt: true, totalUpserted: true, errorMessage: true },
    }),
  ])

  return NextResponse.json({ returns, count: returns.length, lastSync: lastJob })
}
