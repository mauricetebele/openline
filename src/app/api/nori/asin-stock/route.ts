/**
 * /api/nori/asin-stock — Nori (Grok Bot) posts the competitor stock it read for
 * a 'probe_asin_stock' request.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (same as the other Nori callbacks). Listed in PUBLIC_PATHS in src/middleware.ts.
 *
 * Nori MUST read these offers in a SEPARATE ANONYMOUS browser session — never the
 * logged-in Amazon session it uses for Seller Central tasks.
 *
 * POST (application/json):
 *   { requestId: string,          // the NoriRequest id from the webhook
 *     asin: string,
 *     offers: [ { sellerId?: string, sellerName?: string, condition?: string,
 *                 fulfillment?: 'FBA'|'FBM', price?: number, unitsLeft: number|null } ],
 *     error?: string }            // optional; if the probe failed
 *
 *   200 { ok: true, stored: <n> } · 4xx { ok: false, error }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { checkNoriResultAuth } from '@/lib/nori-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  requestId: z.string().trim().min(1),
  asin: z.string().trim().max(20).optional(),
  error: z.string().trim().max(2000).optional().nullable(),
  offers: z.array(z.object({
    sellerId: z.string().trim().max(60).optional().nullable(),
    sellerName: z.string().trim().max(200).optional().nullable(),
    condition: z.string().trim().max(60).optional().nullable(),
    fulfillment: z.string().trim().max(10).optional().nullable(),
    price: z.coerce.number().optional().nullable(),
    unitsLeft: z.coerce.number().int().nonnegative().optional().nullable(),
  })).max(100).optional().default([]),
})

export async function POST(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }
  const { requestId, offers, error } = parsed.data

  const request = await prisma.noriRequest.findUnique({ where: { id: requestId } })
  if (!request || request.action !== 'probe_asin_stock') {
    return NextResponse.json({ ok: false, error: 'Unknown probe_asin_stock requestId' }, { status: 404 })
  }

  if (error) {
    await prisma.noriRequest.update({ where: { id: requestId }, data: { status: 'error', result: error.slice(0, 2000) } })
    return NextResponse.json({ ok: true, stored: 0 })
  }

  await prisma.noriRequest.update({
    where: { id: requestId },
    data: { status: 'done', result: JSON.stringify({ offers }) },
  })
  return NextResponse.json({ ok: true, stored: offers.length })
}
