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

// "Pending Label" is a short-lived live state on Amazon: the seller has a limited
// window to provide a return label before Amazon auto-issues a returnless refund.
// The flat-file report never flips resolved returns off AmazonUnPaidLabel, so we
// approximate Seller Central's list with: recent return date + not yet fully
// refunded. Empirically this reproduces the Seller Central "Pending Label" set.
const PENDING_LABEL_WINDOW_DAYS = 7

export async function GET(req: Request) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const daysParam = Number(new URL(req.url).searchParams.get('days'))
  const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(90, daysParam) : PENDING_LABEL_WINDOW_DAYS
  const cutoff = new Date()
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - days)

  const [candidates, lastJob] = await Promise.all([
    prisma.mFNReturn.findMany({
      where: {
        labelType: 'AmazonUnPaidLabel',
        labelPaidBy: 'Seller',
        trackingNumber: null,
        threatArchivedAt: null,
        returnDate: { gte: cutoff },
      },
      orderBy: { returnDate: 'desc' },
      select: {
        id: true, orderId: true, rmaId: true, asin: true, sku: true, title: true,
        quantity: true, returnReason: true, returnStatus: true, resolution: true,
        returnDate: true, returnValue: true, currency: true,
        refundedAmount: true, orderAmount: true, updatedAt: true,
      },
      take: 2000,
    }),
    prisma.mFNReturnSyncJob.findFirst({
      orderBy: { startedAt: 'desc' },
      select: { status: true, startedAt: true, completedAt: true, totalUpserted: true, errorMessage: true },
    }),
  ])

  // Drop returns Amazon has already fully refunded (returnless refund issued) —
  // a column-vs-column comparison Prisma can't express in `where`.
  const returns = candidates
    .filter((r) => {
      if (r.refundedAmount == null) return true
      if (r.orderAmount == null) return true
      return Number(r.refundedAmount) < Number(r.orderAmount)
    })
    .map(({ refundedAmount, orderAmount, ...rest }) => rest)

  return NextResponse.json({ returns, count: returns.length, windowDays: days, lastSync: lastJob })
}
