/**
 * POST /api/returns/needs-label/[id]/resend
 * Re-dispatch Nori to upload an already-generated return label. Does not
 * generate a second UPS label.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import {
  dispatchMfnReturnLabelUpload,
  isNeedsLabelIgnored,
  lookupBuyerAddress,
  serializeNeedsLabelStatus,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'

export async function POST(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const row = await prisma.mFNReturn.findUnique({
    where: { id: params.id },
    select: {
      id: true, orderId: true, rmaId: true,
      sellerReturnLabelId: true, sellerReturnTracking: true,
      sellerReturnLabelUploadedAt: true, trackingNumber: true,
      needsLabelArchivedStatus: true, needsLabelIgnoredAt: true,
    },
  })
  if (!row) return NextResponse.json({ error: 'Return not found' }, { status: 404 })
  if (isNeedsLabelIgnored(row)) {
    return NextResponse.json({ error: 'This return is ignored. Restore it from Archived before re-sending to Nori.' }, { status: 409 })
  }
  if (row.sellerReturnLabelUploadedAt || row.trackingNumber) {
    return NextResponse.json({ error: 'This return label is already uploaded' }, { status: 409 })
  }
  if (!row.sellerReturnLabelId || !row.sellerReturnTracking) {
    return NextResponse.json({ error: 'Generate a return label first' }, { status: 409 })
  }

  const current = await serializeNeedsLabelStatus(row.id)
  if (current?.status === 'nori_uploading') {
    return NextResponse.json({
      ok: true,
      deduped: true,
      labelStatus: current.status,
      noriRequestId: current.nori?.id ?? null,
    })
  }

  const buyer = await lookupBuyerAddress(row.orderId)
  const nori = await dispatchMfnReturnLabelUpload({
    returnId: row.id,
    amazonOrderId: row.orderId,
    rmaId: row.rmaId,
    trackingNumber: row.sellerReturnTracking,
    buyerName: buyer?.name ?? '',
    origin: req.nextUrl.origin,
  })

  if (nori.request?.id) {
    await prisma.mFNReturn.update({
      where: { id: row.id },
      data: { sellerReturnLabelNoriRequestId: nori.request.id },
    }).catch(() => {})
  }

  if (!nori.ok) {
    return NextResponse.json({ error: nori.error ?? 'Failed to send request to Nori', request: nori.request }, { status: nori.httpStatus })
  }

  const status = await serializeNeedsLabelStatus(row.id)
  return NextResponse.json({
    ok: true,
    deduped: false,
    labelStatus: status?.status ?? 'nori_uploading',
    noriRequestId: nori.request?.id ?? null,
    trackingNumber: row.sellerReturnTracking,
  })
}
