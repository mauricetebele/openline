/**
 * GET /api/auto-process/runs/[runId] — one Auto Process cycle's full record:
 * counts, per-order decision trail, and (for a cycle that started a label
 * batch) each batched order's live label purchase result.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { loadAutoProcessRunDetail } from '@/lib/auto-process/runs'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: { runId: string } }) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const run = await loadAutoProcessRunDetail(params.runId)
  if (!run) return NextResponse.json({ error: 'Run not found' }, { status: 404 })
  return NextResponse.json(run, { headers: { 'Cache-Control': 'no-store' } })
}
