/**
 * POST /api/returns/needs-label/tracking-refresh
 * Auto-refresh stale (>6h) UPS statuses for archived Label Uploaded rows.
 * Rate-limited: at most 8 lookups per call, and at most once per minute
 * per server instance.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  deriveNeedsLabelArchiveTag,
  isSellerReturnTrackingStale,
  MFN_RETURN_LABEL_NORI_ACTION,
  NEEDS_LABEL_TRACKING_AUTO_REFRESH_COOLDOWN_MS,
  NEEDS_LABEL_TRACKING_AUTO_REFRESH_LIMIT,
  refreshSellerReturnTracking,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

let lastAutoRefreshAt = 0

export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const now = Date.now()
  if (now - lastAutoRefreshAt < NEEDS_LABEL_TRACKING_AUTO_REFRESH_COOLDOWN_MS) {
    return NextResponse.json({ ok: true, skipped: true, refreshed: 0, results: [] })
  }
  lastAutoRefreshAt = now

  const doneJobs = await prisma.noriRequest.findMany({
    where: { action: MFN_RETURN_LABEL_NORI_ACTION, status: 'done' },
    select: { orderId: true },
  })
  const noriDoneIds = Array.from(new Set(doneJobs.map(j => j.orderId).filter((id): id is string => Boolean(id))))

  const candidates = await prisma.mFNReturn.findMany({
    where: {
      OR: [
        { sellerReturnLabelUploadedAt: { not: null } },
        { needsLabelArchivedStatus: 'label_uploaded' },
        ...(noriDoneIds.length ? [{ id: { in: noriDoneIds } }] : []),
      ],
    },
    select: {
      id: true,
      sellerReturnTracking: true,
      trackingNumber: true,
      sellerReturnLabelUploadedAt: true,
      needsLabelArchivedStatus: true,
      needsLabelIgnoredAt: true,
      sellerReturnTrackingCheckedAt: true,
    },
    take: 500,
  })

  const noriDone = new Set(noriDoneIds)
  const stale = candidates
    .filter(r => deriveNeedsLabelArchiveTag({
      ...r,
      noriStatus: noriDone.has(r.id) ? 'done' : null,
    }) === 'label_uploaded')
    .filter(r => Boolean(r.sellerReturnTracking || r.trackingNumber))
    .filter(r => isSellerReturnTrackingStale(r.sellerReturnTrackingCheckedAt, now))
    .slice(0, NEEDS_LABEL_TRACKING_AUTO_REFRESH_LIMIT)

  const results: { id: string; ok: boolean; status?: string | null; error?: string }[] = []
  for (const row of stale) {
    const refreshed = await refreshSellerReturnTracking(row.id)
    if (refreshed.ok) {
      results.push({ id: row.id, ok: true, status: refreshed.sellerReturnTrackingStatus })
    } else {
      results.push({ id: row.id, ok: false, error: refreshed.error })
    }
  }

  return NextResponse.json({
    ok: true,
    skipped: false,
    refreshed: results.filter(r => r.ok).length,
    results,
  })
}
