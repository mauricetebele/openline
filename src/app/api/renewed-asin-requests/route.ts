/**
 * GET  /api/renewed-asin-requests?status=
 * POST /api/renewed-asin-requests  — create a draft and auto-assign a UPC.
 * Admin only.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { createRenewedAsinRequest, listRenewedAsinRequests, serializeRequest } from '@/lib/renewed-asin-requests/store'
import { INTERNAL_SKU_MAX_LENGTH, parseAsin, parseDifferences, parseInternalSku, RENEWED_ASIN_REQUEST_STATUSES } from '@/lib/renewed-asin-requests/types'
import { availableUpcCount } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

const differenceSchema = z.object({
  attribute: z.string().max(80).optional().default(''),
  referenceValue: z.string().max(200).optional().default(''),
  newValue: z.string().max(200).optional().default(''),
})

const createSchema = z.object({
  referenceAsin: z.string().trim().min(1),
  referenceTitle: z.string().max(500).optional().default(''),
  differences: z.array(differenceSchema).max(40).optional().default([]),
  notes: z.string().max(5000).optional().nullable(),
  newTitle: z.string().max(500).optional().nullable(),
  imagesFromAsin: z.string().max(40).optional().nullable(),
  internalSku: z.string().max(INTERNAL_SKU_MAX_LENGTH + 20).optional().nullable(),
})

export async function GET(req: NextRequest) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const status = req.nextUrl.searchParams.get('status')
  const requests = await listRenewedAsinRequests(status)
  return NextResponse.json({
    requests: requests.map(r => serializeRequest(r)),
    availableUpcCount: await availableUpcCount(),
    statuses: RENEWED_ASIN_REQUEST_STATUSES,
  })
}

export async function POST(req: NextRequest) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }
  const asin = parseAsin(parsed.data.referenceAsin)
  if (!asin) return NextResponse.json({ error: 'Reference ASIN must be 10 characters' }, { status: 400 })

  let imagesFromAsin: string | null = null
  if (parsed.data.imagesFromAsin?.trim()) {
    const imagesAsin = parseAsin(parsed.data.imagesFromAsin)
    if (!imagesAsin) return NextResponse.json({ error: 'Use Images From ASIN must be 10 characters' }, { status: 400 })
    imagesFromAsin = imagesAsin
  }

  const internalSku = parseInternalSku(parsed.data.internalSku)
  if (internalSku && internalSku.length > INTERNAL_SKU_MAX_LENGTH) {
    return NextResponse.json({ error: `Internal SKU must be ${INTERNAL_SKU_MAX_LENGTH} characters or fewer` }, { status: 400 })
  }

  const request = await createRenewedAsinRequest({
    referenceAsin: asin,
    referenceTitle: parsed.data.referenceTitle.trim(),
    differences: parseDifferences(parsed.data.differences),
    notes: parsed.data.notes,
    newTitle: parsed.data.newTitle,
    imagesFromAsin,
    internalSku,
  }, actorFromUser(auth.user))

  return NextResponse.json({ request: serializeRequest(request) })
}
