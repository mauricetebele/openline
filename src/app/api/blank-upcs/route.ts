/**
 * GET  /api/blank-upcs?status=
 * POST /api/blank-upcs  { text } or multipart CSV/TXT upload.
 * Admin only. Validates UPC-A check digits and dedupes.
 */
import { NextRequest, NextResponse } from 'next/server'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { importBlankUpcs, listBlankUpcs } from '@/lib/renewed-asin-requests/store'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const status = req.nextUrl.searchParams.get('status')
  const upcs = await listBlankUpcs(status)
  const grouped = await prisma.blankUpc.groupBy({ by: ['status'], _count: { _all: true } })
  const counts = { available: 0, assigned: 0, used: 0, void: 0 }
  for (const row of grouped) {
    if (row.status in counts) counts[row.status as keyof typeof counts] = row._count._all
  }
  return NextResponse.json({ upcs, counts })
}

async function readImportText(req: NextRequest): Promise<string | null> {
  const contentType = req.headers.get('content-type') ?? ''
  if (contentType.includes('multipart/form-data')) {
    const form = await req.formData()
    const file = form.get('file')
    const text = form.get('text')
    if (typeof text === 'string' && text.trim()) return text
    if (file && typeof file === 'object' && 'text' in file) return await (file as File).text()
    return null
  }
  const body = await req.json().catch(() => null) as { text?: string } | null
  return typeof body?.text === 'string' ? body.text : null
}

export async function POST(req: NextRequest) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const text = await readImportText(req)
  if (!text?.trim()) return NextResponse.json({ error: 'Paste UPCs or upload a CSV' }, { status: 400 })

  const result = await importBlankUpcs(text, actorFromUser(auth.user))
  return NextResponse.json({ ok: true, ...result })
}
