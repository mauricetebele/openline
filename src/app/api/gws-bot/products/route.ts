/**
 * POST /api/gws-bot/products — create a watched GoWholesale product.
 * Body: { title, url?, sku?, maxQty?, enabled?, notes?, conditionCaps?: [{ condition, maxPrice }] }
 * `sku` / `baseId` are derived from the manual SKU (if given) or the URL.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { deriveGwsIds, formatZodError, gwsProductCreateSchema } from '@/lib/gws-bot'
import { toProductDto } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const parsed = gwsProductCreateSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 })

  const d = parsed.data
  const ids = deriveGwsIds({ sku: d.sku, url: d.url })
  try {
    const row = await prisma.gwsBotProduct.create({
      data: {
        title: d.title,
        sku: ids.sku,
        baseId: ids.baseId,
        url: d.url ?? null,
        maxQty: d.maxQty ?? null,
        enabled: d.enabled,
        notes: d.notes ?? null,
        conditionCaps: d.conditionCaps,
      },
    })
    return NextResponse.json({ ok: true, product: toProductDto(row) }, { status: 201 })
  } catch (err) {
    console.error('[gws-bot] product POST failed', err)
    return NextResponse.json({ error: 'Failed to create product' }, { status: 500 })
  }
}
