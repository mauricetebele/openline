/**
 * POST /api/orders/pick-list/email
 * Body: { orderIds: string[], showLocations?: boolean }
 *
 * Builds the pick list as a PDF (server-side) and emails it to the configured
 * warehouse address (StoreSettings.warehouseEmail, falling back to the store
 * email). Mirrors the /api/wholesale/email Resend pattern.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { resend } from '@/lib/resend'
import { loadPickListOrders } from '@/lib/pick-list-data'
import { generatePickListPdf, type PickPdfItem } from '@/lib/generate-pick-list-pdf'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const FROM = 'Open Line Mobility <maurice@openline.us>'

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const orderIds: string[] = Array.isArray(body?.orderIds) ? body.orderIds.filter((x: unknown) => typeof x === 'string') : []
  const showLocations = body?.showLocations !== false
  if (orderIds.length === 0) return NextResponse.json({ error: 'No orders selected' }, { status: 400 })

  // Resolve the warehouse recipient (configurable in Settings).
  const settings = await prisma.storeSettings.findUnique({
    where: { id: 'singleton' },
    select: { warehouseEmail: true, email: true },
  })
  const to = (settings?.warehouseEmail || settings?.email || '').trim()
  if (!to) {
    return NextResponse.json({ error: 'No warehouse email configured. Set it in Settings → Store.' }, { status: 400 })
  }

  const orders = await loadPickListOrders(orderIds)

  // Aggregate by internal SKU + grade (same grouping as the on-screen pick list).
  const map = new Map<string, PickPdfItem>()
  for (const o of orders) {
    for (const item of o.items) {
      const sku = item.internalSku ?? item.sellerSku
      const grade = item.reservations[0]?.grade ?? null
      const key = `${sku ?? '\x00'}::${grade ?? ''}`
      const existing = map.get(key)
      if (existing) {
        existing.totalQty += item.quantityOrdered
        for (const r of item.reservations) existing.locations.push({ warehouse: r.warehouseName, location: r.locationName, qty: r.qtyReserved })
        for (const bc of item.binLocations) {
          const found = existing.bins.find(b => b.bin === bc.bin)
          if (found) found.qty += bc.qty
          else existing.bins.push({ ...bc })
        }
      } else {
        map.set(key, {
          sku,
          grade,
          totalQty: item.quantityOrdered,
          bins: item.binLocations.map(b => ({ ...b })),
          locations: item.reservations.map(r => ({ warehouse: r.warehouseName, location: r.locationName, qty: r.qtyReserved })),
        })
      }
    }
  }
  const items = Array.from(map.values()).sort((a, b) =>
    (a.sku ?? '').localeCompare(b.sku ?? '') || (a.grade ?? '').localeCompare(b.grade ?? ''))

  if (items.length === 0) return NextResponse.json({ error: 'Nothing to pick for the selected orders' }, { status: 400 })

  const totalUnits = items.reduce((s, i) => s + i.totalQty, 0)
  const generatedAt = new Date().toLocaleString('en-US', {
    timeZone: 'America/New_York',
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  })

  const pdf = generatePickListPdf(items, { generatedAt, showLocations, orderCount: orders.length })
  const filename = `pick-list-${new Date().toISOString().slice(0, 10)}.pdf`

  const { error } = await resend.emails.send({
    from: FROM,
    to,
    subject: `Pick List — ${items.length} SKU${items.length !== 1 ? 's' : ''} · ${totalUnits} unit${totalUnits !== 1 ? 's' : ''} (${orders.length} order${orders.length !== 1 ? 's' : ''})`,
    html: `<p>Pick list attached — <strong>${items.length} SKUs · ${totalUnits} units</strong> across ${orders.length} order(s).</p><p>Generated ${generatedAt} by ${user.name || user.email}.</p>`,
    attachments: [{ filename, content: pdf }],
  })
  if (error) {
    return NextResponse.json({ error: `Email failed: ${error.message ?? String(error)}` }, { status: 502 })
  }

  return NextResponse.json({ ok: true, to, skus: items.length, units: totalUnits })
}
