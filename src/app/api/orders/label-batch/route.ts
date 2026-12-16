/**
 * GET  /api/orders/label-batch          — list recent batch history
 * POST /api/orders/label-batch          — create a new batch
 * Body: { orderIds: string[], isTest?: boolean }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdminOrEmployee } from '@/lib/auth-helpers'
import { reapStuckLabelBatches, runLabelBatch } from '@/lib/label-batch'
import { waitUntil } from '@vercel/functions'

export const dynamic = 'force-dynamic'
export const maxDuration = 300 // 5 minutes — batch labels can take a while

const bodySchema = z.object({
  orderIds: z.array(z.string().min(1)).min(1),
  isTest:   z.boolean().optional().default(false),
})

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const roleErr = requireAdminOrEmployee(user)
  if (roleErr) return roleErr

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request', issues: parsed.error.issues }, { status: 400 })
  }

  const { orderIds, isTest } = parsed.data

  // Load PROCESSING orders — only eligible ones proceed
  const candidates = await prisma.order.findMany({
    where: {
      id:             { in: orderIds },
      workflowStatus: 'PROCESSING',
    },
    select: {
      id:               true,
      presetRateId:     true,
      presetRateCarrier: true,
      presetRateAmount: true,
      presetRateError:  true,
      appliedPresetId:  true,
    },
  })

  // Eligible: no rate error AND has a captured rate (V2 rate ID, carrier, or amount)
  const eligible = candidates.filter(o =>
    !o.presetRateError &&
    (o.presetRateId != null || o.presetRateCarrier != null || o.presetRateAmount != null),
  )

  if (eligible.length === 0) {
    return NextResponse.json(
      { error: 'No eligible orders — ensure orders are in PROCESSING status with a captured rate' },
      { status: 400 },
    )
  }

  const batch = await prisma.labelBatch.create({
    data: {
      isTest,
      totalOrders: eligible.length,
      items: {
        create: eligible.map(o => ({ orderId: o.id })),
      },
    },
  })

  // Start processing immediately in the background (waitUntil keeps this
  // invocation alive after the response) so the first label buys right away —
  // no waiting on the client round-trip to /continue. The client still calls
  // /continue as a backup; per-item atomic claims make concurrent runs safe.
  waitUntil(runLabelBatch(batch.id).catch(err => console.error('[LabelBatch] kickoff error for batch=%s:', batch.id, err)))

  return NextResponse.json({
    batchId:     batch.id,
    totalOrders: eligible.length,
    skipped:     orderIds.length - eligible.length,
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

  return NextResponse.json(batches)
}
