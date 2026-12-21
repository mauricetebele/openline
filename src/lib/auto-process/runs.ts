/**
 * Read helpers for Auto Process run history (auto_process_runs) used by the
 * Shipping Batches tab.
 */
import type { AutoProcessRun } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type {
  AutoProcessOrderDecision, AutoProcessRunBrief, AutoProcessRunDetail,
  AutoProcessRunStatus, AutoProcessRunSummary,
} from './run-types'

type BriefRow = Pick<AutoProcessRun, 'id' | 'status' | 'startedAt' | 'finishedAt' | 'error' | 'summary'>

export const briefSelect = {
  id: true, status: true, startedAt: true, finishedAt: true, error: true, summary: true,
} as const

export function toRunBrief(r: BriefRow): AutoProcessRunBrief {
  return {
    id:         r.id,
    status:     r.status as AutoProcessRunStatus,
    startedAt:  r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    error:      r.error,
    summary:    slimSummary(r.summary as unknown as AutoProcessRunSummary | null),
  }
}

/** Drop the capped skippedOrders list from briefs — the decisions carry the full per-order record. */
function slimSummary(s: AutoProcessRunSummary | null): AutoProcessRunSummary | null {
  if (!s || typeof s !== 'object') return null
  return { ...s, skippedOrders: [] }
}

/** labelBatchId → run brief, for the batches list. Never throws. */
export async function loadAutoProcessRunBriefs(batchIds: string[]): Promise<Map<string, AutoProcessRunBrief>> {
  const out = new Map<string, AutoProcessRunBrief>()
  if (batchIds.length === 0) return out
  try {
    const rows = await prisma.autoProcessRun.findMany({
      where:  { labelBatchId: { in: batchIds } },
      select: { ...briefSelect, labelBatchId: true },
    })
    for (const r of rows) if (r.labelBatchId) out.set(r.labelBatchId, toRunBrief(r))
  } catch (e) {
    console.error('[AutoProcess] could not load run records for batches:', e)
  }
  return out
}

/** Full run record with live label purchase results for its batch. */
export async function loadAutoProcessRunDetail(runId: string): Promise<AutoProcessRunDetail | null> {
  const r = await prisma.autoProcessRun.findUnique({ where: { id: runId } })
  if (!r) return null
  const labelResults: AutoProcessRunDetail['labelResults'] = {}
  if (r.labelBatchId) {
    const items = await prisma.labelBatchItem.findMany({
      where:  { batchId: r.labelBatchId },
      select: { orderId: true, status: true, error: true },
    })
    for (const it of items) labelResults[it.orderId] = { status: it.status, error: it.error }
  }
  return {
    ...toRunBrief(r),
    labelBatchId: r.labelBatchId,
    decisions:    Array.isArray(r.decisions) ? (r.decisions as unknown as AutoProcessOrderDecision[]) : [],
    labelResults,
  }
}
