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
