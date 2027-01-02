/**
 * GET /api/returns/needs-label
 * MFN returns that are auto-authorized but still need a seller-provided return
 * label (labelType = AmazonUnPaidLabel, labelPaidBy = Seller, no tracking yet).
 * If we don't upload a label, Amazon may issue a returnless refund.
 *
 * Active rows stay on this list after we generate a UPS label until Nori (or the
 * PATCH callback) marks the label uploaded to Seller Central. Ignored rows and
 * uploaded labels live on the Archived tab (`view=archived`).
 *
 * Query:
 *   days — active-list window (default 7)
 *   view — `active` (default) or `archived`
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  deriveMfnReturnLabelStatus,
  deriveNeedsLabelArchiveTag,
  isNeedsLabelIgnored,
  MFN_RETURN_LABEL_NORI_ACTION,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

// "Pending Label" is a short-lived live state on Amazon: the seller has a limited
// window to provide a return label before Amazon auto-issues a returnless refund.
// The flat-file report never flips resolved returns off AmazonUnPaidLabel, so we
// approximate Seller Central's list with: recent return date + not yet fully
// refunded. Empirically this reproduces the Seller Central "Pending Label" set.
const PENDING_LABEL_WINDOW_DAYS = 7

const ROW_SELECT = {
  id: true, orderId: true, rmaId: true, asin: true, sku: true, title: true,
  quantity: true, returnReason: true, returnStatus: true, resolution: true,
  returnDate: true, returnValue: true, currency: true,
  refundedAmount: true, orderAmount: true, updatedAt: true,
  trackingNumber: true,
  sellerReturnLabelId: true, sellerReturnTracking: true, sellerReturnCarrier: true,
  sellerReturnLabelGeneratedAt: true, sellerReturnLabelUploadedAt: true,
  sellerReturnLabelNoriRequestId: true, sellerReturnLabelUploadNote: true,
  needsLabelArchivedStatus: true, needsLabelIgnoredAt: true, needsLabelIgnoredBy: true,
  sellerReturnTrackingStatus: true, sellerReturnTrackingCheckedAt: true,
} as const

type NeedsLabelDbRow = {
  id: string
  orderId: string
  rmaId: string | null
  asin: string | null
  sku: string | null
  title: string | null
  quantity: number | null
  returnReason: string | null
  returnStatus: string | null
  resolution: string | null
  returnDate: Date | null
  returnValue: unknown
  currency: string | null
  refundedAmount: unknown
  orderAmount: unknown
  updatedAt: Date
  trackingNumber: string | null
  sellerReturnLabelId: string | null
  sellerReturnTracking: string | null
  sellerReturnCarrier: string | null
  sellerReturnLabelGeneratedAt: Date | null
  sellerReturnLabelUploadedAt: Date | null
  sellerReturnLabelNoriRequestId: string | null
  sellerReturnLabelUploadNote: string | null
  needsLabelArchivedStatus: string | null
  needsLabelIgnoredAt: Date | null
  needsLabelIgnoredBy: string | null
  sellerReturnTrackingStatus: string | null
  sellerReturnTrackingCheckedAt: Date | null
}

async function latestNoriByReturnId(returnIds: string[]) {
  const noriJobs = returnIds.length
    ? await prisma.noriRequest.findMany({
        where: { action: MFN_RETURN_LABEL_NORI_ACTION, orderId: { in: returnIds } },
        orderBy: { createdAt: 'desc' },
      })
    : []
  const latestNori = new Map<string, (typeof noriJobs)[number]>()
  for (const job of noriJobs) {
    if (job.orderId && !latestNori.has(job.orderId)) latestNori.set(job.orderId, job)
  }
  return latestNori
}

function serializeRow(
  row: NeedsLabelDbRow,
  nori: { id: string; status: string; result: string | null } | null,
) {
  const { refundedAmount: _refunded, orderAmount: _order, ...rest } = row
  const labelStatus = deriveMfnReturnLabelStatus({
    sellerReturnLabelId: rest.sellerReturnLabelId,
    sellerReturnLabelUploadedAt: rest.sellerReturnLabelUploadedAt,
    noriStatus: nori?.status ?? null,
  })
  const archiveTag = deriveNeedsLabelArchiveTag({
    needsLabelArchivedStatus: rest.needsLabelArchivedStatus,
    needsLabelIgnoredAt: rest.needsLabelIgnoredAt,
    sellerReturnLabelUploadedAt: rest.sellerReturnLabelUploadedAt,
    noriStatus: nori?.status ?? null,
  })
  return {
    ...rest,
    labelStatus,
    archiveTag,
    noriRequestId: nori?.id ?? rest.sellerReturnLabelNoriRequestId,
    noriStatus: nori?.status ?? null,
    noriResult: nori?.result ?? null,
  }
}

async function loadArchivedRows() {
  const doneJobs = await prisma.noriRequest.findMany({
    where: { action: MFN_RETURN_LABEL_NORI_ACTION, status: 'done' },
    select: { orderId: true },
  })
  const noriDoneIds = Array.from(new Set(doneJobs.map(j => j.orderId).filter((id): id is string => Boolean(id))))

  const candidates = await prisma.mFNReturn.findMany({
    where: {
      OR: [
        { needsLabelArchivedStatus: 'ignored' },
        { needsLabelIgnoredAt: { not: null } },
        { sellerReturnLabelUploadedAt: { not: null } },
        { needsLabelArchivedStatus: 'label_uploaded' },
        ...(noriDoneIds.length ? [{ id: { in: noriDoneIds }, sellerReturnLabelId: { not: null } }] : []),
      ],
    },
    orderBy: { updatedAt: 'desc' },
    select: ROW_SELECT,
    take: 2000,
  })

  const latestNori = await latestNoriByReturnId(candidates.map(r => r.id))
  const archived = candidates
    .map(row => serializeRow(row, latestNori.get(row.id) ?? null))
    .filter(r => r.archiveTag === 'ignored' || r.archiveTag === 'label_uploaded')

  archived.sort((a, b) => {
    const aTime = new Date(
      a.archiveTag === 'label_uploaded'
        ? (a.sellerReturnLabelUploadedAt ?? a.updatedAt)
        : (a.needsLabelIgnoredAt ?? a.updatedAt),
    ).getTime()
    const bTime = new Date(
      b.archiveTag === 'label_uploaded'
        ? (b.sellerReturnLabelUploadedAt ?? b.updatedAt)
        : (b.needsLabelIgnoredAt ?? b.updatedAt),
    ).getTime()
    return bTime - aTime
  })

  return archived
}

export async function GET(req: Request) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const url = new URL(req.url)
  const daysParam = Number(url.searchParams.get('days'))
  const days = Number.isFinite(daysParam) && daysParam > 0 ? Math.min(90, daysParam) : PENDING_LABEL_WINDOW_DAYS
  const view = url.searchParams.get('view') === 'archived' ? 'archived' : 'active'
  const cutoff = new Date()
  cutoff.setHours(0, 0, 0, 0)
  cutoff.setDate(cutoff.getDate() - days)

  const lastJobPromise = prisma.mFNReturnSyncJob.findFirst({
    orderBy: { startedAt: 'desc' },
    select: { status: true, startedAt: true, completedAt: true, totalUpserted: true, errorMessage: true },
  })

  if (view === 'archived') {
    const [returns, lastJob] = await Promise.all([loadArchivedRows(), lastJobPromise])
    return NextResponse.json({
      returns,
      count: returns.length,
      archivedCount: returns.length,
      windowDays: days,
      lastSync: lastJob,
      view,
    })
  }

  const [candidates, lastJob, archived] = await Promise.all([
    prisma.mFNReturn.findMany({
      where: {
        labelType: 'AmazonUnPaidLabel',
        labelPaidBy: 'Seller',
        trackingNumber: null,
        threatArchivedAt: null,
        returnDate: { gte: cutoff },
        sellerReturnLabelUploadedAt: null,
        needsLabelIgnoredAt: null,
      },
      orderBy: { returnDate: 'desc' },
      select: ROW_SELECT,
      take: 2000,
    }),
    lastJobPromise,
    loadArchivedRows(),
  ])

  // Drop returns Amazon has already fully refunded (returnless refund issued) —
  // a column-vs-column comparison Prisma can't express in `where`.
  const open = candidates.filter((r) => {
    if (r.refundedAmount == null) return true
    if (r.orderAmount == null) return true
    return Number(r.refundedAmount) < Number(r.orderAmount)
  })

  const latestNori = await latestNoriByReturnId(open.map(r => r.id))

  const returns = open
    .map(row => serializeRow(row, latestNori.get(row.id) ?? null))
    .filter(r => r.labelStatus !== 'uploaded' && !isNeedsLabelIgnored(r) && r.archiveTag == null)

  return NextResponse.json({
    returns,
    count: returns.length,
    archivedCount: archived.length,
    windowDays: days,
    lastSync: lastJob,
    view,
  })
}
