/**
 * GET /api/auto-process/feed?limit=40 — Auto Process activity only, newest
 * first, for the phone "Auto Shipping Batches" view (/m/auto-shipping-batches).
 *
 * One entry per Auto Process cycle (auto_process_runs):
 *   - kind 'batch' — the cycle started a label batch; carries the batch's live
 *                    progress (status, counts, per-order item status)
 *   - kind 'run'   — the cycle started no batch (nothing qualified, refresh
 *                    failed, aborted, or still running)
 * Manual label batches never appear: only batches linked to a run are returned.
 *
 * Read-only apart from the same stalled-batch reaper GET /api/orders/label-batch
 * runs. Same access as that list and /api/auto-process/runs (any signed-in user;
 * middleware already keeps non-internal roles out of /api/auto-process).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { reapStuckLabelBatches } from '@/lib/label-batch'
import { briefSelect, toRunBrief } from '@/lib/auto-process/runs'
import type { AutoProcessFeedEntry, LabelBatchStatusValue } from '@/lib/auto-process/run-types'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get('limit')) || 40, 1), 100)

  // Same as the Shipping Batches list: only fails batches with no progress for
  // 20 minutes, so a stalled auto batch doesn't show "Processing" forever.
  try { await reapStuckLabelBatches() } catch (e) { console.error('[AutoProcess feed] reaper failed:', e) }

  const rows = await prisma.autoProcessRun.findMany({
    orderBy: { startedAt: 'desc' },
    take:    limit + 1,
    select: {
      ...briefSelect,
      labelBatch: {
        select: {
          id: true, status: true, isTest: true, totalOrders: true, completed: true, failed: true,
          createdAt: true, completedAt: true,
          items: {
            orderBy: { createdAt: 'asc' },
            select: { id: true, orderId: true, status: true, error: true, order: { select: { amazonOrderId: true, olmNumber: true } } },
          },
        },
      },
    },
  })

  const hasMore = rows.length > limit
  const entries: AutoProcessFeedEntry[] = rows.slice(0, limit).map(r => {
    const run = toRunBrief(r)
    const b = r.labelBatch
    if (!b) return { kind: 'run', run }
    return {
      kind: 'batch',
      run,
      batch: {
        id:          b.id,
        status:      b.status as LabelBatchStatusValue,
        isTest:      b.isTest,
        totalOrders: b.totalOrders,
        completed:   b.completed,
        failed:      b.failed,
        createdAt:   b.createdAt.toISOString(),
        completedAt: b.completedAt?.toISOString() ?? null,
        items: b.items.map(it => ({
          id:            it.id,
          orderId:       it.orderId,
          status:        it.status as LabelBatchStatusValue,
          error:         it.error,
          amazonOrderId: it.order.amazonOrderId,
          olmNumber:     it.order.olmNumber,
        })),
      },
    }
  })

  return NextResponse.json({ entries, hasMore }, { headers: { 'Cache-Control': 'no-store' } })
}
