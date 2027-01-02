/**
 * GET/PATCH /api/nori/mfn-return-labels/[id]
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`.
 * Listed in PUBLIC_PATHS in src/middleware.ts.
 *
 * GET — the generated return label for Nori to upload in Seller Central:
 *   { orderId, returnRequestId, rmaId, trackingNumber, carrier: 'UPS',
 *     fileName, contentType, contentBase64 }
 *   Always a JPEG (Amazon accepts JPEG or TIFF only). Built from
 *   ReturnLabel.labelImageData, the PNG the existing return-label feature
 *   stores for its JPEG download. 404/422 if that PNG is missing.
 *
 * PATCH — mark the return's label as uploaded to Seller Central:
 *   { uploadedAt?: ISO string, note?: string }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { prisma } from '@/lib/prisma'
import {
  loadStoredReturnLabel,
  markMfnReturnLabelUploaded,
  jpegFromStoredReturnLabel,
} from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const patchSchema = z.object({
  uploadedAt: z.string().max(40).optional().nullable(),
  note: z.string().max(5000).optional().nullable(),
})

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const row = await prisma.mFNReturn.findUnique({
    where: { id: params.id },
    select: {
      id: true, orderId: true, rmaId: true,
      sellerReturnLabelId: true, sellerReturnTracking: true, sellerReturnCarrier: true,
    },
  })
  if (!row) return NextResponse.json({ ok: false, error: 'Return not found' }, { status: 404 })
  if (!row.sellerReturnLabelId) {
    return NextResponse.json({ ok: false, error: 'No generated label on this return' }, { status: 404 })
  }

  const stored = await loadStoredReturnLabel(row.sellerReturnLabelId)
  if (!stored) return NextResponse.json({ ok: false, error: 'Label not found' }, { status: 404 })

  const jpeg = jpegFromStoredReturnLabel(stored as unknown as Record<string, unknown>)
  if (!jpeg.ok) return NextResponse.json({ ok: false, error: jpeg.error }, { status: 422 })
  const file = jpeg.file

  return NextResponse.json({
    ok: true,
    orderId: row.orderId,
    returnId: row.id,
    returnRequestId: row.rmaId,
    rmaId: row.rmaId,
    trackingNumber: row.sellerReturnTracking || stored.trackingNumber,
    carrier: row.sellerReturnCarrier || 'UPS',
    fileName: file.fileName,
    contentType: file.contentType,
    contentBase64: file.contentBase64,
  })
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const body = await req.json().catch(() => null)
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  let uploadedAt: Date | null = null
  if (parsed.data.uploadedAt) {
    const d = new Date(parsed.data.uploadedAt)
    if (Number.isNaN(d.getTime())) {
      return NextResponse.json({ ok: false, error: 'uploadedAt must be an ISO timestamp' }, { status: 400 })
    }
    uploadedAt = d
  }

  const result = await markMfnReturnLabelUploaded(params.id, {
    uploadedAt,
    note: parsed.data.note ?? null,
  })
  if (!result) return NextResponse.json({ ok: false, error: 'Return not found' }, { status: 404 })
  if ('error' in result) return NextResponse.json({ ok: false, error: result.error }, { status: 409 })

  return NextResponse.json({
    ok: true,
    returnId: result.row.id,
    uploadedAt: result.row.sellerReturnLabelUploadedAt,
    trackingNumber: result.row.trackingNumber,
  })
}
