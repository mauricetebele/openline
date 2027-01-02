/**
 * Singleton "MFN Needs Label" alert.
 *
 * Counts unarchived Amazon MFN returns that still need a seller-provided return
 * label (the same set shown on Returns ▸ MFN Needs Label), and maintains ONE
 * non-archived Alert of type MFN_NEEDS_LABEL reflecting that count. When the
 * count drops to 0 the alert is archived; when it rises the alert re-surfaces.
 */
import { prisma } from '@/lib/prisma'
import { MFN_RETURN_LABEL_NORI_ACTION } from '@/lib/mfn-return-labels'

const ALERT_TYPE = 'MFN_NEEDS_LABEL'
const WINDOW_DAYS = 7 // Amazon auto-refunds unlabeled returns after 7 days

/** Count of unarchived MFN returns that still need a return label (matches the page). */
export async function countActiveNeedsLabelReturns(days = WINDOW_DAYS): Promise<number> {
  const cutoff = new Date()
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - days)

  const candidates = await prisma.mFNReturn.findMany({
    where: {
      labelType: 'AmazonUnPaidLabel',
      labelPaidBy: 'Seller',
      trackingNumber: null,
      threatArchivedAt: null,
      returnDate: { gte: cutoff },
      sellerReturnLabelUploadedAt: null,
      needsLabelIgnoredAt: null,
      needsLabelArchivedStatus: null, // exclude ignored / already-uploaded
    },
    select: { id: true, refundedAmount: true, orderAmount: true },
    take: 5000,
  })

  // Not yet fully refunded (returnless refund not issued).
  const open = candidates.filter((r) =>
    r.refundedAmount == null || r.orderAmount == null || Number(r.refundedAmount) < Number(r.orderAmount),
  )
  if (!open.length) return 0

  // Exclude any Nori already reported as uploaded ('done').
  const done = await prisma.noriRequest.findMany({
    where: { action: MFN_RETURN_LABEL_NORI_ACTION, status: 'done', orderId: { in: open.map((r) => r.id) } },
    select: { orderId: true },
  })
  const doneIds = new Set(done.map((j) => j.orderId))
  return open.filter((r) => !doneIds.has(r.id)).length
}

/** Create/update/clear the singleton MFN-needs-label alert. */
export async function refreshMfnNeedsLabelAlert(): Promise<{ count: number }> {
  const count = await countActiveNeedsLabelReturns()
  const existing = await prisma.alert.findFirst({
    where: { type: ALERT_TYPE, archivedAt: null },
    orderBy: { createdAt: 'desc' },
  })

  if (count === 0) {
    if (existing) await prisma.alert.update({ where: { id: existing.id }, data: { archivedAt: new Date() } })
    return { count }
  }

  const s = count === 1 ? '' : 's'
  const title = `${count} Amazon MFN return${s} need a return label`
  const message = `There ${count === 1 ? 'is' : 'are'} ${count} Amazon MFN Return${s} that need a return label. Upload a label (Returns ▸ MFN Needs Label) or Amazon may issue a returnless refund.`
  const metadata = { count, href: '/returns/needs-label' }

  if (existing) {
    const prevCount = Number((existing.metadata as { count?: unknown } | null)?.count ?? 0)
    await prisma.alert.update({
      where: { id: existing.id },
      // Re-surface (mark unread) only when the backlog grows.
      data: { title, message, metadata, ...(count > prevCount ? { readAt: null } : {}) },
    })
  } else {
    await prisma.alert.create({ data: { type: ALERT_TYPE, title, message, metadata } })
  }
  return { count }
}
