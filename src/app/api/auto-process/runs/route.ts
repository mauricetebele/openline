/**
 * GET /api/auto-process/runs — recent Auto Process cycles that did NOT start a
 * label batch (nothing qualified, refresh failed, aborted, or still running),
 * for the "Auto Processed runs (no label batch)" section of the Shipping
 * Batches tab. Cycles that started a batch are shown on that batch's card.
 * Lightweight: counts only — the per-order decisions come from /runs/[runId].
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { briefSelect, toRunBrief } from '@/lib/auto-process/runs'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit')) || 20, 1), 100)
  const rows = await prisma.autoProcessRun.findMany({
    where:   { labelBatchId: null },
    orderBy: { startedAt: 'desc' },
    take:    limit,
    select:  briefSelect,
  })
  return NextResponse.json(rows.map(toRunBrief), { headers: { 'Cache-Control': 'no-store' } })
}
