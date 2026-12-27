/**
 * PATCH  /api/gws-bot/products/[id] — partial update of a watched product.
 *        Re-derives sku / baseId whenever `sku` or `url` is in the body.
 *        `conditionCaps`, when present, replaces the whole caps list.
 * DELETE /api/gws-bot/products/[id] — delete it (run logs keep their copy, productId → NULL).
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { deriveGwsIds, formatZodError, gwsProductUpdateSchema } from '@/lib/gws-bot'
import { toProductDto } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

type Ctx = { params: { id: string } }

function isNotFound(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025'
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const parsed = gwsProductUpdateSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: formatZodError(parsed.error) }, { status: 400 })
  const d = parsed.data

  try {
    const existing = await prisma.gwsBotProduct.findUnique({ where: { id: params.id } })
    if (!existing) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    const data: Prisma.GwsBotProductUpdateInput = {}
    if (d.title !== undefined) data.title = d.title
    if (d.maxQty !== undefined) data.maxQty = d.maxQty
    if (d.enabled !== undefined) data.enabled = d.enabled
    if (d.notes !== undefined) data.notes = d.notes
    if (d.conditionCaps !== undefined) data.conditionCaps = d.conditionCaps
    if (d.url !== undefined) data.url = d.url
    if (d.sku !== undefined || d.url !== undefined) {
      const ids = deriveGwsIds({
        sku: d.sku !== undefined ? d.sku : existing.sku,
        url: d.url !== undefined ? d.url : existing.url,
      })
      data.sku = ids.sku
      data.baseId = ids.baseId
    }

    const row = await prisma.gwsBotProduct.update({ where: { id: params.id }, data })
    return NextResponse.json({ ok: true, product: toProductDto(row) })
  } catch (err) {
    if (isNotFound(err)) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    console.error('[gws-bot] product PATCH failed', err)
    return NextResponse.json({ error: 'Failed to update product' }, { status: 500 })
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    await prisma.gwsBotProduct.delete({ where: { id: params.id } })
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (isNotFound(err)) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    console.error('[gws-bot] product DELETE failed', err)
    return NextResponse.json({ error: 'Failed to delete product' }, { status: 500 })
  }
}
