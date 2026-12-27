/**
 * POST /api/nori/gws-bot/log — Nori records a GoWholesale restock check / action.
 * Body: { productId?, productTitle, sku?, url?, condition?, unitPrice?, qty?,
 *         status: added_to_cart | reserved | skipped_price_cap | skipped_condition
 *                 | skipped_disabled | sold_out | error, note? }
 * An unknown productId is stored as NULL (the title/sku copy is kept).
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (checkNoriResultAuth). Covered by '/api/nori/gws-bot' in PUBLIC_PATHS.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { prisma } from '@/lib/prisma'
import { extractGwsSku, formatZodError, gwsRunLogSchema } from '@/lib/gws-bot'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const unauthorized = checkNoriResultAuth(req)
  if (unauthorized) return unauthorized

  const body = await req.json().catch(() => null)
  const parsed = gwsRunLogSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: formatZodError(parsed.error) }, { status: 400 })
  }
  const d = parsed.data

  try {
    let productId: string | null = d.productId ?? null
    if (productId) {
      const exists = await prisma.gwsBotProduct.findUnique({ where: { id: productId }, select: { id: true } })
      if (!exists) productId = null
    }
    const log = await prisma.gwsBotRunLog.create({
      data: {
        productId,
        productTitle: d.productTitle,
        sku: extractGwsSku(d.sku) ?? extractGwsSku(d.url) ?? (d.sku || null),
        url: d.url || null,
        condition: d.condition || null,
        unitPrice: d.unitPrice ?? null,
        qty: d.qty ?? null,
        status: d.status,
        note: d.note || null,
      },
    })
    return NextResponse.json({ ok: true, log }, { status: 201 })
  } catch (err) {
    console.error('[nori/gws-bot/log] POST failed', err)
    return NextResponse.json({ ok: false, error: 'Failed to record run log' }, { status: 500 })
  }
}
