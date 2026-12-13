/**
 * Manual shipping-label upload for an order (e.g. labels bought via Amazon
 * "Buy Shipping" rather than through the app).
 *
 *   POST   /api/orders/[orderId]/upload-label   — upload ONE label PDF
 *   GET    /api/orders/[orderId]/upload-label   — current upload progress
 *   DELETE /api/orders/[orderId]/upload-label?uploadId=…  — remove one upload
 *
 * Each uploaded PDF represents one label/unit. The server reformats every PDF
 * to a 4×6" thermal page on upload. Once the number of uploaded labels reaches
 * the order's total quantity, the labels are merged into the order's OrderLabel
 * and the order advances to AWAITING_VERIFICATION — at which point the
 * warehouse can print them from the Awaiting Verification printer button.
 *
 * POST body (JSON): { labelData: string (base64 PDF/PNG/JPEG), trackingNumber?: string,
 *                     carrier?: string, fileName?: string }
 * Save/dedupe/qty-cap/finalize logic lives in src/lib/labels/save-upload.ts and
 * is shared with the Nori callback (POST /api/nori/labels).
 *
 * View/download one stored label: GET /api/orders/[orderId]/upload-label/[uploadId]
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { saveLabelUploads, listLabelUploads, totalQtyOf, type SkipCode } from '@/lib/labels/save-upload'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const SKIP_STATUS: Record<SkipCode, number> = {
  duplicate: 409, qty_full: 409, not_unshipped: 409, unsupported: 415, invalid: 422,
}

export async function POST(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    select: { id: true, workflowStatus: true },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Labels can only be uploaded for Unshipped orders.' }, { status: 409 })
  }

  const body = await req.json().catch(() => ({}))
  const rawLabel: string | undefined = typeof body.labelData === 'string' ? body.labelData : undefined
  if (!rawLabel) return NextResponse.json({ error: 'labelData (base64 PDF) is required' }, { status: 400 })
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

  const result = await saveLabelUploads(order.id, [{
    fileName: str(body.fileName),
    bytes: new Uint8Array(Buffer.from(rawLabel, 'base64')),
    trackingNumber: str(body.trackingNumber),
    carrier: str(body.carrier),
    cost: body.cost != null && !isNaN(Number(body.cost)) ? Number(body.cost) : null,
  }], { source: 'manual' })

  if (result.saved === 0) {
    const skip = result.skipped[0]
    return NextResponse.json(
      { error: skip?.reason ?? 'Label was not saved', uploaded: result.uploaded, totalQty: result.totalQty },
      { status: skip ? SKIP_STATUS[skip.code] : 422 },
    )
  }
  return NextResponse.json({
    uploaded: result.uploaded, totalQty: result.totalQty, finalized: result.finalized, labels: result.labels,
  })
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { items: { select: { quantityOrdered: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

  const uploads = await listLabelUploads(order.id)
  return NextResponse.json({
    totalQty: totalQtyOf(order.items),
    uploaded: uploads.length,
    finalized: order.workflowStatus !== 'PROCESSING',
    workflowStatus: order.workflowStatus,
    uploads,
  })
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const uploadId = req.nextUrl.searchParams.get('uploadId')
  if (!uploadId) return NextResponse.json({ error: 'uploadId is required' }, { status: 400 })

  const order = await prisma.order.findUnique({ where: { id: params.orderId }, select: { workflowStatus: true } })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Labels can only be removed while the order is Unshipped. Void the label to redo.' }, { status: 409 })
  }

  await prisma.orderLabelUpload.deleteMany({ where: { id: uploadId, orderId: params.orderId } })
  const uploaded = await prisma.orderLabelUpload.count({ where: { orderId: params.orderId } })
  return NextResponse.json({ uploaded })
}
