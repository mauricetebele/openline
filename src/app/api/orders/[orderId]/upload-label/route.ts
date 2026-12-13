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
 * POST body (JSON): { labelData: string (base64 PDF), trackingNumber?: string }
 * This is the same contract an automated uploader (e.g. grokbot) can call.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { reformatPdfTo4x6, mergeLabelPdfs } from '@/lib/labels/reformat-4x6'
import { timingSafeEqual } from 'crypto'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const totalQtyOf = (items: { quantityOrdered: number }[]) =>
  items.reduce((s, i) => s + (i.quantityOrdered ?? 0), 0)

/** True if the request carries the grokbot service token (constant-time). */
function hasServiceToken(req: NextRequest): boolean {
  const expected = process.env.GROKBOT_API_TOKEN
  if (!expected) return false
  const header = req.headers.get('authorization') ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return false
  const a = Buffer.from(token), b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Authorize via logged-in session OR the grokbot service token. */
async function authorize(req: NextRequest): Promise<boolean> {
  if (hasServiceToken(req)) return true
  return !!(await getAuthUser())
}

export async function POST(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  if (!(await authorize(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { items: { select: { quantityOrdered: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (order.workflowStatus !== 'PROCESSING') {
    return NextResponse.json({ error: 'Labels can only be uploaded for Unshipped orders.' }, { status: 409 })
  }

  const body = await req.json().catch(() => ({}))
  const rawLabel: string | undefined = typeof body.labelData === 'string' ? body.labelData : undefined
  const trackingNumber: string | null =
    typeof body.trackingNumber === 'string' && body.trackingNumber.trim() ? body.trackingNumber.trim() : null
  const cost: number | null =
    body.cost != null && !isNaN(Number(body.cost)) ? Number(body.cost) : null
  if (!rawLabel) return NextResponse.json({ error: 'labelData (base64 PDF) is required' }, { status: 400 })

  const totalQty = totalQtyOf(order.items)
  const existing = await prisma.orderLabelUpload.count({ where: { orderId: order.id } })
  if (existing >= totalQty) {
    return NextResponse.json({ error: `All ${totalQty} label(s) already uploaded for this order.` }, { status: 409 })
  }

  // Reformat the uploaded PDF to a single-page 4×6 label.
  let reformatted: string
  try {
    const srcBytes = new Uint8Array(Buffer.from(rawLabel, 'base64'))
    if (srcBytes.length === 0) throw new Error('Empty file')
    const out = await reformatPdfTo4x6(srcBytes)
    reformatted = Buffer.from(out).toString('base64')
  } catch (e) {
    return NextResponse.json(
      { error: `Could not reformat this PDF to a 4×6 label: ${e instanceof Error ? e.message : 'invalid PDF'}` },
      { status: 422 },
    )
  }

  await prisma.orderLabelUpload.create({
    data: { orderId: order.id, labelData: reformatted, trackingNumber, cost, sequence: existing + 1 },
  })
  const uploaded = existing + 1

  // Finalize when every label is in: merge → OrderLabel (+ per-label packages &
  // costs) → advance to verification.
  let finalized = false
  if (uploaded >= totalQty) {
    await finalizeUploads(order.id, order.shipTracking)
    finalized = true
  }

  return NextResponse.json({ uploaded, totalQty, finalized })
}

/**
 * Merge the uploaded 4×6 labels into the order's OrderLabel, create one
 * OrderShipmentPackage per label that has a tracking number (so per-label
 * tracking + cost show in the order view / manifest), roll the per-label costs
 * up to the label + order totals, and advance the order to verification.
 */
async function finalizeUploads(orderId: string, shipTracking: string | null) {
  const uploads = await prisma.orderLabelUpload.findMany({
    where: { orderId },
    orderBy: { sequence: 'asc' },
    select: { labelData: true, trackingNumber: true, cost: true, sequence: true },
  })
  const mergedBytes = await mergeLabelPdfs(uploads.map(u => u.labelData))
  const mergedB64 = Buffer.from(mergedBytes).toString('base64')
  const trackings = uploads.map(u => u.trackingNumber).filter(Boolean) as string[]
  const labelTracking = trackings.length ? Array.from(new Set(trackings)).join(', ') : (shipTracking || 'MANUAL UPLOAD')
  const costs = uploads.map(u => (u.cost != null ? Number(u.cost) : null)).filter((c): c is number => c != null)
  const totalCost = costs.length ? costs.reduce((s, c) => s + c, 0) : null

  await prisma.$transaction([
    prisma.orderLabel.upsert({
      where:  { orderId },
      create: {
        orderId, trackingNumber: labelTracking, labelData: mergedB64,
        labelFormat: 'pdf', carrier: 'Amazon Buy Shipping', isTest: false, shipmentCost: totalCost,
      },
      update: {
        trackingNumber: labelTracking, labelData: mergedB64, labelFormat: 'pdf',
        carrier: 'Amazon Buy Shipping', shipmentCost: totalCost,
      },
    }),
    // Rebuild the per-label packages from the uploads (uploads are the source of
    // truth for these orders).
    prisma.orderShipmentPackage.deleteMany({ where: { orderId, carrier: 'Amazon Buy Shipping' } }),
    ...uploads
      .filter(u => u.trackingNumber)
      .map(u => prisma.orderShipmentPackage.create({
        data: { orderId, carrier: 'Amazon Buy Shipping', trackingNumber: u.trackingNumber!, cost: u.cost ?? null, sequence: u.sequence },
      })),
    prisma.order.update({
      where: { id: orderId },
      data: { workflowStatus: 'AWAITING_VERIFICATION', manualShipCost: totalCost },
    }),
  ])
}

/** PATCH — set/edit the shipping cost of one uploaded label. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  if (!(await authorize(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const uploadId: string | undefined = typeof body.uploadId === 'string' ? body.uploadId : undefined
  if (!uploadId) return NextResponse.json({ error: 'uploadId is required' }, { status: 400 })
  const cost: number | null = body.cost != null && !isNaN(Number(body.cost)) ? Number(body.cost) : null

  const upd = await prisma.orderLabelUpload.updateMany({
    where: { id: uploadId, orderId: params.orderId },
    data:  { cost },
  })
  if (upd.count === 0) return NextResponse.json({ error: 'Label not found' }, { status: 404 })

  // If the order already finalized, re-sync the per-label package cost + totals.
  const order = await prisma.order.findUnique({ where: { id: params.orderId }, select: { workflowStatus: true } })
  if (order && order.workflowStatus !== 'PROCESSING') {
    const uploads = await prisma.orderLabelUpload.findMany({
      where: { orderId: params.orderId }, orderBy: { sequence: 'asc' },
      select: { trackingNumber: true, cost: true, sequence: true },
    })
    const costs = uploads.map(u => (u.cost != null ? Number(u.cost) : null)).filter((c): c is number => c != null)
    const totalCost = costs.length ? costs.reduce((s, c) => s + c, 0) : null
    const ops = [
      prisma.orderLabel.updateMany({ where: { orderId: params.orderId }, data: { shipmentCost: totalCost } }),
      prisma.order.update({ where: { id: params.orderId }, data: { manualShipCost: totalCost } }),
      ...uploads.filter(u => u.trackingNumber).map(u =>
        prisma.orderShipmentPackage.updateMany({
          where: { orderId: params.orderId, sequence: u.sequence, carrier: 'Amazon Buy Shipping' },
          data:  { cost: u.cost ?? null },
        })),
    ]
    await prisma.$transaction(ops)
  }

  return NextResponse.json({ ok: true })
}

export async function GET(
  req: NextRequest,
  { params }: { params: { orderId: string } },
) {
  if (!(await authorize(req))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { items: { select: { quantityOrdered: true } } },
  })
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

  const rows = await prisma.orderLabelUpload.findMany({
    where: { orderId: order.id },
    orderBy: { sequence: 'asc' },
    select: { id: true, sequence: true, trackingNumber: true, cost: true, createdAt: true },
  })
  const uploads = rows.map(u => ({ ...u, cost: u.cost != null ? Number(u.cost) : null }))
  const costs = uploads.map(u => u.cost).filter((c): c is number => c != null)
  return NextResponse.json({
    totalQty: totalQtyOf(order.items),
    uploaded: uploads.length,
    totalCost: costs.length ? costs.reduce((s, c) => s + c, 0) : null,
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
