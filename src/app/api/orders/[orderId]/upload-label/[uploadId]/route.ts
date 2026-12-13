/**
 * GET /api/orders/[orderId]/upload-label/[uploadId]
 *
 * Streams one stored (4×6-reformatted) uploaded label as application/pdf.
 * Inline by default (opens in the browser's PDF viewer); ?download=1 sends it
 * as an attachment. User-authed.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(
  req: NextRequest,
  { params }: { params: { orderId: string; uploadId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const upload = await prisma.orderLabelUpload.findFirst({
    where: { id: params.uploadId, orderId: params.orderId },
    select: { labelData: true, sequence: true, fileName: true, order: { select: { amazonOrderId: true } } },
  })
  if (!upload) return NextResponse.json({ error: 'Label not found' }, { status: 404 })

  const bytes = Buffer.from(upload.labelData, 'base64')
  const base = `${upload.order.amazonOrderId}-label-${upload.sequence}`.replace(/[^A-Za-z0-9._-]+/g, '_')
  const disposition = req.nextUrl.searchParams.get('download') === '1' ? 'attachment' : 'inline'

  return new NextResponse(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(bytes.length),
      'Content-Disposition': `${disposition}; filename="${base}.pdf"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

/**
 * PATCH /api/orders/[orderId]/upload-label/[uploadId]
 * Set/edit the shipping cost of one uploaded label. If the order has already
 * finalized, the per-label package cost and the order/label cost totals are
 * re-synced. Body: { cost: number | null }.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: { orderId: string; uploadId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const cost: number | null = body.cost != null && !isNaN(Number(body.cost)) ? Number(body.cost) : null

  const upd = await prisma.orderLabelUpload.updateMany({
    where: { id: params.uploadId, orderId: params.orderId },
    data:  { cost },
  })
  if (upd.count === 0) return NextResponse.json({ error: 'Label not found' }, { status: 404 })

  // If the order already finalized, re-sync the package cost + order/label totals.
  const order = await prisma.order.findUnique({ where: { id: params.orderId }, select: { workflowStatus: true } })
  if (order && order.workflowStatus !== 'PROCESSING') {
    const uploads = await prisma.orderLabelUpload.findMany({
      where: { orderId: params.orderId }, orderBy: { sequence: 'asc' },
      select: { trackingNumber: true, cost: true, sequence: true },
    })
    const costs = uploads.map(u => (u.cost != null ? Number(u.cost) : null)).filter((c): c is number => c != null)
    const totalCost = costs.length ? costs.reduce((s, c) => s + c, 0) : null
    await prisma.$transaction([
      prisma.orderLabel.updateMany({ where: { orderId: params.orderId }, data: { shipmentCost: totalCost } }),
      prisma.order.update({ where: { id: params.orderId }, data: { manualShipCost: totalCost } }),
      ...uploads.filter(u => u.trackingNumber).map(u =>
        prisma.orderShipmentPackage.updateMany({
          where: { orderId: params.orderId, sequence: u.sequence },
          data:  { cost: u.cost ?? null },
        })),
    ])
  }

  return NextResponse.json({ ok: true })
}
