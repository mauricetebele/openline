/**
 * GET/PATCH /api/renewed-asin-requests/[id]
 * Admin only. PATCH updates fields, status, notes, and appends a history event.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import {
  getRenewedAsinRequest,
  latestNoriJobForRequest,
  serializeRequest,
  updateRenewedAsinRequest,
} from '@/lib/renewed-asin-requests/store'
import {
  INTERNAL_SKU_MAX_LENGTH,
  isRenewedAsinRequestStatus,
  parseAsin,
  parseDifferences,
  parseInternalSku,
} from '@/lib/renewed-asin-requests/types'

export const dynamic = 'force-dynamic'

const differenceSchema = z.object({
  attribute: z.string().max(80).optional().default(''),
  referenceValue: z.string().max(200).optional().default(''),
  newValue: z.string().max(200).optional().default(''),
})

const patchSchema = z.object({
  referenceAsin: z.string().trim().min(1).optional(),
  referenceTitle: z.string().max(500).optional(),
  differences: z.array(differenceSchema).max(40).optional(),
  notes: z.string().max(5000).optional().nullable(),
  newTitle: z.string().max(500).optional().nullable(),
  status: z.string().optional(),
  newAsin: z.string().max(20).optional().nullable(),
  amazonCaseId: z.string().max(80).optional().nullable(),
  imagesFromAsin: z.string().max(40).optional().nullable(),
  internalSku: z.string().max(INTERNAL_SKU_MAX_LENGTH + 20).optional().nullable(),
  caseMessageDraft: z.string().max(20000).optional().nullable(),
  note: z.string().max(5000).optional().nullable(),
})

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const request = await getRenewedAsinRequest(params.id)
  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ request: serializeRequest(request), noriJob })
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  let referenceAsin: string | undefined
  if (parsed.data.referenceAsin) {
    const asin = parseAsin(parsed.data.referenceAsin)
    if (!asin) return NextResponse.json({ error: 'Reference ASIN must be 10 characters' }, { status: 400 })
    referenceAsin = asin
  }

  if (parsed.data.status && !isRenewedAsinRequestStatus(parsed.data.status)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  }

  let newAsin: string | null | undefined
  if (parsed.data.newAsin !== undefined) {
    if (!parsed.data.newAsin) newAsin = null
    else {
      const asin = parseAsin(parsed.data.newAsin)
      if (!asin) return NextResponse.json({ error: 'New ASIN must be 10 characters' }, { status: 400 })
      newAsin = asin
    }
  }

  let imagesFromAsin: string | null | undefined
  if (parsed.data.imagesFromAsin !== undefined) {
    if (!parsed.data.imagesFromAsin?.trim()) imagesFromAsin = null
    else {
      const imagesAsin = parseAsin(parsed.data.imagesFromAsin)
      if (!imagesAsin) return NextResponse.json({ error: 'Use Images From ASIN must be 10 characters' }, { status: 400 })
      imagesFromAsin = imagesAsin
    }
  }

  if (parsed.data.status === 'asin_created' && !newAsin) {
    const existing = await getRenewedAsinRequest(params.id)
    if (!existing?.newAsin) {
      return NextResponse.json({ error: 'New ASIN is required when status is asin_created' }, { status: 400 })
    }
  }

  const internalSku = parsed.data.internalSku !== undefined ? parseInternalSku(parsed.data.internalSku) : undefined
  if (internalSku && internalSku.length > INTERNAL_SKU_MAX_LENGTH) {
    return NextResponse.json({ error: `Internal SKU must be ${INTERNAL_SKU_MAX_LENGTH} characters or fewer` }, { status: 400 })
  }

  const request = await updateRenewedAsinRequest(params.id, {
    referenceAsin,
    referenceTitle: parsed.data.referenceTitle,
    differences: parsed.data.differences ? parseDifferences(parsed.data.differences) : undefined,
    notes: parsed.data.notes,
    newTitle: parsed.data.newTitle,
    status: parsed.data.status && isRenewedAsinRequestStatus(parsed.data.status) ? parsed.data.status : undefined,
    newAsin,
    amazonCaseId: parsed.data.amazonCaseId,
    imagesFromAsin,
    internalSku,
    caseMessageDraft: parsed.data.caseMessageDraft,
    note: parsed.data.note,
  }, actorFromUser(auth.user))

  if (!request) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ request: serializeRequest(request), noriJob })
}
