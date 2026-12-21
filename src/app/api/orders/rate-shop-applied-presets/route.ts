/**
 * POST /api/orders/rate-shop-applied-presets
 * Body: { orderIds: string[], accountId: string, shipDate?: string }
 *
 * Rate-shops each order using its applied package preset (appliedPackagePresetId).
 * Each order can have a different preset. Orders without an applied preset are skipped.
 *
 * Streams SSE events matching existing format:
 *   { type: 'rate',  orderId, amazonOrderId, olmNumber, rateAmount, rateCarrier, rateService, rateId, presetName, error }
 *   { type: 'done',  applied, total, skipped, errors }
 *   { type: 'error', error }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { clampShipDate } from '@/lib/ship-date'
import { prepareAppliedPresetRateShop, rateShopAppliedPresetOrders } from '@/lib/rate-shop-applied-presets'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  orderIds:  z.array(z.string().min(1)).min(1),
  accountId: z.string().min(1),
  shipDate:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  fedexDirectOnly: z.boolean().optional(),
  // Restrict the cheapest-rate selection to a single carrier — for days when
  // only one carrier picks up from the warehouse.
  carrierFilter: z.enum(['all', 'ups', 'fedex']).optional(),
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

  const { orderIds, accountId, fedexDirectOnly } = parsed.data
  // Never rate-shop with a past ship date — a tab left open overnight would send
  // yesterday's date, baking it into the rate_id → "Invalid Ship Date" at buy.
  const shipDate = clampShipDate(parsed.data.shipDate)
  const carrierFilter = parsed.data.carrierFilter ?? 'all'

  const orders = await prisma.order.findMany({
    where: { id: { in: orderIds }, accountId },
    include: {
      items: true,
      appliedPackagePreset: true,
    },
  })
  if (orders.length === 0) return NextResponse.json({ error: 'No matching orders found' }, { status: 404 })

  const prep = await prepareAppliedPresetRateShop(fedexDirectOnly)
  if (!prep.ok) return NextResponse.json({ error: prep.error }, { status: prep.status })
  console.log('[rate-shop-applied-presets] amazonV2CarrierId=%s fedexDirectOnly=%s carrierFilter=%s', prep.ctx.amazonV2CarrierId, fedexDirectOnly, carrierFilter)

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      function send(data: object) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
      }

      try {
        // Rate shop logic lives in lib/rate-shop-applied-presets (shared with the
        // Auto Process cron).
        const { applied, skipped, errors } = await rateShopAppliedPresetOrders(
          prep.ctx, orders, { shipDate, fedexDirectOnly, carrierFilter }, send,
        )

        send({ type: 'done', applied, total: orders.length, skipped, errors })
      } catch (fatalErr) {
        send({ type: 'error', error: fatalErr instanceof Error ? fatalErr.message : String(fatalErr) })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type':  'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection':    'keep-alive',
    },
  })
}
