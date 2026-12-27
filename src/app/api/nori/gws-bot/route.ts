/**
 * GET /api/nori/gws-bot — Nori's single-call lookup when a GoWholesale restock
 * alert fires: { ok, enabled, products: [{ id, title, sku, baseId, url, enabled,
 * maxQty, notes, conditionCaps: [{ condition, maxPrice }] }] }.
 * Match order (see src/lib/gws-bot.ts): exact SKU → base numeric ID → title.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (checkNoriResultAuth). Listed in PUBLIC_PATHS in src/middleware.ts.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { getGwsBotConfig, listGwsBotProducts } from '@/lib/gws-bot-server'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const unauthorized = checkNoriResultAuth(req)
  if (unauthorized) return unauthorized

  try {
    const [config, products] = await Promise.all([getGwsBotConfig(), listGwsBotProducts()])
    return NextResponse.json({
      ok: true,
      enabled: config.enabled,
      products: products.map(p => ({
        id: p.id,
        title: p.title,
        sku: p.sku,
        baseId: p.baseId,
        url: p.url,
        enabled: p.enabled,
        maxQty: p.maxQty,
        notes: p.notes,
        conditionCaps: p.conditionCaps,
      })),
    })
  } catch (err) {
    console.error('[nori/gws-bot] GET failed', err)
    return NextResponse.json({ ok: false, error: 'Failed to load GWS Bot rules' }, { status: 500 })
  }
}
