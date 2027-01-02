/**
 * GET /api/returns/needs-label/[id]/label
 * Authenticated download of the generated return label as JPEG, built from
 * ReturnLabel.labelImageData (the PNG the existing return-label feature stores).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { jpegFromStoredReturnLabel, loadStoredReturnLabel } from '@/lib/mfn-return-labels'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const row = await prisma.mFNReturn.findUnique({
    where: { id: params.id },
    select: { sellerReturnLabelId: true, sellerReturnTracking: true },
  })
  if (!row?.sellerReturnLabelId) {
    return NextResponse.json({ error: 'No generated label on this return' }, { status: 404 })
  }

  const stored = await loadStoredReturnLabel(row.sellerReturnLabelId)
  if (!stored) return NextResponse.json({ error: 'Label not found' }, { status: 404 })

  const jpeg = jpegFromStoredReturnLabel(stored as unknown as Record<string, unknown>)
  if (!jpeg.ok) return NextResponse.json({ error: jpeg.error }, { status: 422 })
  const file = jpeg.file

  const download = req.nextUrl.searchParams.get('download') === '1'
  if (download) {
    const bytes = Buffer.from(file.contentBase64, 'base64')
    return new NextResponse(bytes, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `attachment; filename="${file.fileName}"`,
        'Cache-Control': 'no-store',
      },
    })
  }

  return NextResponse.json({
    orderId: stored.amazonOrderId,
    trackingNumber: stored.trackingNumber,
    carrier: 'UPS',
    fileName: file.fileName,
    contentType: file.contentType,
    contentBase64: file.contentBase64,
  })
}
