/**
 * GET  /api/orders/label-batch          — list recent batch history
 * POST /api/orders/label-batch          — create a new batch
 * Body: { orderIds: string[], isTest?: boolean }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { createLabelBatchForOrders, reapStuckLabelBatches, runLabelBatch } from '@/lib/label-batch'
import { waitUntil } from '@vercel/functions'
import { loadAutoProcessRunBriefs } from '@/lib/auto-process/runs'

export const dynamic = 'force-dynamic'
export const maxDuration = 300 // 5 minutes — batch labels can take a while

const bodySchema = z.object({
  orderIds: z.array(z.string().min(1)).min(1),
  isTest:   z.boolean().optional().default(false),
})

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
  }

  const { orderIds, isTest } = parsed.data

  // Eligibility (PROCESSING + captured rate, no rate error) and creation live in
  // lib/label-batch (shared with the Auto Process cycle).
  const created = await createLabelBatchForOrders(orderIds, { isTest })
  if (!created) {
    return NextResponse.json(
      { error: 'No eligible orders — ensure orders are in PROCESSING status with a captured rate' },
      { status: 400 },
    )
  }
  const { batchId, totalOrders } = created

  // Start processing immediately in the background (waitUntil keeps this
  // invocation alive after the response) so the first label buys right away —
  // no waiting on the client round-trip to /continue. The client still calls
  // /continue as a backup; per-item atomic claims make concurrent runs safe.
  waitUntil(runLabelBatch(batchId).catch(err => console.error('[LabelBatch] kickoff error for batch=%s:', batchId, err)))

  return NextResponse.json({
    batchId,
    totalOrders,
    skipped:     orderIds.length - totalOrders,
  })
}

export async function GET(_req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Only reap batches genuinely stalled (no progress for 20 min) — never a
  // long-but-advancing batch. Server-side resume keeps active batches moving.
  await reapStuckLabelBatches()

  const batches = await prisma.labelBatch.findMany({
    orderBy: { createdAt: 'desc' },
    take:    100,
    include: {
      items: {
        orderBy: { createdAt: 'asc' },
        select: {
          id:      true,
          orderId: true,
          status:  true,
          error:   true,
          order:   { select: { amazonOrderId: true, olmNumber: true } },
        },
      },
    },
  })

  // Mark batches started by Auto Process (linked run record). Separate,
  // best-effort query so the batch list never breaks on it — manual batches
  // are returned exactly as before, with autoProcessRun: null.
  const runByBatch = await loadAutoProcessRunBriefs(batches.map(b => b.id))

  return NextResponse.json(batches.map(b => ({ ...b, autoProcessRun: runByBatch.get(b.id) ?? null })))
}
