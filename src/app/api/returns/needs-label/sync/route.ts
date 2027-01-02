/**
 * POST /api/returns/needs-label/sync
 * Ad-hoc refresh of MFN returns over a wide (45-day) return-date window for all
 * active accounts, so auto-authorized "needs label" returns pick up their
 * current Amazon status (e.g. flip to Completed once a label/refund lands).
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { syncMfnReturns } from '@/lib/amazon/mfn-returns'
import { refreshMfnNeedsLabelAlert } from '@/lib/mfn-needs-label-alert'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const LOOKBACK_DAYS = 45

export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const accounts = await prisma.amazonAccount.findMany({ where: { isActive: true } })
  if (accounts.length === 0) return NextResponse.json({ ok: true, upserted: 0, errors: [] })

  const end = new Date(Date.now() - 5 * 60 * 1000)
  const start = new Date(end.getTime() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000)

  let upserted = 0
  const errors: string[] = []
  for (const account of accounts) {
    const job = await prisma.mFNReturnSyncJob.create({
      data: { accountId: account.id, startDate: start, endDate: end, status: 'IN_PROGRESS' },
    })
    try {
      const r = await syncMfnReturns(account.id, job.id, start, end)
      upserted += r.totalUpserted
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      errors.push(message)
      await prisma.mFNReturnSyncJob.update({
        where: { id: job.id },
        data: { status: 'FAILED', errorMessage: message, completedAt: new Date() },
      })
    }
  }

  // Keep the MFN-needs-label alert in sync with the refreshed data.
  await refreshMfnNeedsLabelAlert().catch(() => {})

  return NextResponse.json({ ok: errors.length === 0, upserted, errors })
}
