/**
 * POST /api/returns/needs-label/[id]/generate
 * Generate a UPS return label with the existing generateReturnLabel() service,
 * store it, then dispatch Nori action mfn_return_label_upload.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  dispatchMfnReturnLabelUpload,
  generateAndStoreMfnReturnLabel,
  serializeNeedsLabelStatus,
  validateGenerateInput,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = validateGenerateInput(body as Record<string, unknown>)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const generated = await generateAndStoreMfnReturnLabel(params.id, parsed.data)
  if (!generated.ok) {
    return NextResponse.json({ error: generated.error }, { status: generated.httpStatus })
  }

  const row = await prisma.mFNReturn.findUnique({
    where: { id: params.id },
    select: { id: true, orderId: true, rmaId: true },
  })
  if (!row) return NextResponse.json({ error: 'Return not found' }, { status: 404 })

  const nori = await dispatchMfnReturnLabelUpload({
    returnId: row.id,
    amazonOrderId: row.orderId,
    rmaId: row.rmaId,
    trackingNumber: generated.trackingNumber,
    buyerName: parsed.data.shipFromName,
    origin: req.nextUrl.origin,
  })

  if (nori.request?.id) {
    await prisma.mFNReturn.update({
      where: { id: row.id },
      data: { sellerReturnLabelNoriRequestId: nori.request.id },
    }).catch(() => {})
  }

  const status = await serializeNeedsLabelStatus(row.id)
  return NextResponse.json({
    ok: true,
    trackingNumber: generated.trackingNumber,
    returnLabelId: generated.returnLabelId,
    shipmentCost: generated.shipmentCost,
    noriDispatched: nori.ok,
    noriError: nori.ok ? null : (nori.error ?? 'Failed to send request to Nori'),
    labelStatus: status?.status ?? (nori.ok ? 'nori_uploading' : 'label_generated'),
    noriRequestId: nori.request?.id ?? null,
  })
}
