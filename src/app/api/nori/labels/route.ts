/**
 * /api/nori/labels — Nori (Grok Bot) uploads the Buy Shipping labels it
 * reprinted from Seller Central for a 'retrieve_labels' request.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (same as /api/nori/result). Listed in PUBLIC_PATHS in src/middleware.ts.
 *
 * `orderId` is the AMAZON order id (e.g. 112-1234567-1234567). If several
 * accounts have that id, the unshipped (PROCESSING) one is used.
 *
 * POST — attach one or more labels (each file = ONE label / unit).
 *   multipart/form-data:
 *     orderId          (required)
 *     requestId        (optional; the NoriRequest id from the webhook)
 *     trackingNumber   (optional; applies to EVERY file in this call)
 *     carrier          (optional; applies to EVERY file in this call)
 *     file | files     (one or more parts; PDF, PNG or JPEG)
 *     → send one label per call if you want per-label tracking/carrier.
 *   application/json:
 *     { orderId, requestId?, labels: [{ fileName, contentBase64, trackingNumber?, carrier? }] }
 *
 *   NOTE: Vercel limits request bodies to 4.5 MB. Uploading ONE label per call
 *   always works (a label PDF is typically < 200 KB); batch several only if the
 *   total stays well under the limit (base64 JSON inflates size by ~33%).
 *
 *   Repeated calls append. Per-order dedupe: same sha256 of the original bytes,
 *   or same trackingNumber → skipped. Labels beyond the order's total qty are
 *   skipped (not an error). When uploads reach total qty the labels are merged
 *   into the order's OrderLabel and the order moves to AWAITING_VERIFICATION.
 *
 *   200 { ok: true, saved, skipped: [{ fileName, reason }], uploaded, totalQty,
 *         finalized, labels: [{ id, sequence, fileName, trackingNumber, carrier,
 *         contentHash, source, requestId, createdAt }] }
 *   400 bad body · 401 auth · 404 order not found · 409 order not unshipped /
 *   not Amazon MFN · 415 unsupported content type — all { ok: false, error }
 *
 * GET ?orderId=<amazon order id> — current state:
 *   { ok, orderId, totalQty, uploaded, finalized, workflowStatus, labels: [...] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { findAmazonOrder } from '@/lib/labels/retrieve'
import { labelUploadBlocker } from '@/lib/labels/eligibility'
import { saveLabelUploads, listLabelUploads, totalQtyOf, type LabelInput, type LabelUploadRow } from '@/lib/labels/save-upload'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_FILES = 50

const optStr = z.string().trim().max(200).optional().nullable()

const jsonSchema = z.object({
  orderId: z.string().trim().min(1).max(100),
  requestId: optStr,
  labels: z.array(z.object({
    fileName: z.string().trim().max(300).optional().nullable(),
    contentBase64: z.string().min(1),
    trackingNumber: optStr,
    carrier: optStr,
    cost: z.coerce.number().optional().nullable(),
  })).min(1).max(MAX_FILES),
})

const fail = (error: string, status: number, extra?: Record<string, unknown>) =>
  NextResponse.json({ ok: false, error, ...extra }, { status })

function serialize(labels: LabelUploadRow[]) {
  return labels.map(l => ({
    id: l.id, sequence: l.sequence, fileName: l.fileName, trackingNumber: l.trackingNumber,
    carrier: l.carrier, contentHash: l.contentHash, source: l.source, requestId: l.requestId,
    cost: l.cost, createdAt: l.createdAt,
  }))
}

/** Accept raw base64 or a data: URL. */
function decodeBase64(s: string): Uint8Array {
  const comma = s.startsWith('data:') ? s.indexOf(',') : -1
  return new Uint8Array(Buffer.from(comma >= 0 ? s.slice(comma + 1) : s, 'base64'))
}

export async function POST(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const contentType = (req.headers.get('content-type') ?? '').toLowerCase()
  let amazonOrderId: string
  let requestId: string | null = null
  const inputs: LabelInput[] = []

  if (contentType.startsWith('multipart/form-data')) {
    let form: FormData
    try { form = await req.formData() } catch {
      return fail('Invalid multipart body', 400)
    }
    const field = (k: string) => {
      const v = form.get(k)
      return typeof v === 'string' && v.trim() ? v.trim() : null
    }
    const orderId = field('orderId')
    if (!orderId) return fail('orderId is required', 400)
    amazonOrderId = orderId
    requestId = field('requestId')
    const trackingNumber = field('trackingNumber')
    const carrier = field('carrier')
    const costField = field('cost')
    const cost = costField != null && !isNaN(Number(costField)) ? Number(costField) : null
    const parts = [...form.getAll('file'), ...form.getAll('files')].filter(
      (v): v is File => typeof v !== 'string',
    )
    if (parts.length === 0) return fail('At least one file part ("file" or "files") is required', 400)
    if (parts.length > MAX_FILES) return fail(`At most ${MAX_FILES} files per call`, 400)
    for (const p of parts) {
      inputs.push({
        fileName: p.name || null,
        bytes: new Uint8Array(await p.arrayBuffer()),
        trackingNumber, carrier, cost,
      })
    }
  } else if (contentType.startsWith('application/json')) {
    let body: unknown
    try { body = await req.json() } catch {
      return fail('Invalid JSON', 400)
    }
    const parsed = jsonSchema.safeParse(body)
    if (!parsed.success) return fail('Invalid body', 400, { issues: parsed.error.issues })
    amazonOrderId = parsed.data.orderId
    requestId = parsed.data.requestId ?? null
    for (const l of parsed.data.labels) {
      inputs.push({
        fileName: l.fileName ?? null,
        bytes: decodeBase64(l.contentBase64),
        trackingNumber: l.trackingNumber ?? null,
        carrier: l.carrier ?? null,
        cost: l.cost ?? null,
      })
    }
  } else {
    return fail('Content-Type must be multipart/form-data or application/json', 415)
  }

  const order = await findAmazonOrder(amazonOrderId)
  if (!order) return fail(`Order ${amazonOrderId} not found`, 404)
  const blocker = labelUploadBlocker(order)
  if (blocker) return fail(blocker, 409, { workflowStatus: order.workflowStatus })

  try {
    const r = await saveLabelUploads(order.id, inputs, { source: 'nori', requestId })
    return NextResponse.json({
      ok: true,
      saved: r.saved,
      skipped: r.skipped.map(s => ({ fileName: s.fileName, reason: s.reason })),
      uploaded: r.uploaded,
      totalQty: r.totalQty,
      finalized: r.finalized,
      labels: serialize(r.labels),
    })
  } catch (e) {
    console.error('[nori/labels] save failed', e)
    return fail(e instanceof Error ? e.message : 'Failed to save labels', 500)
  }
}

export async function GET(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const amazonOrderId = req.nextUrl.searchParams.get('orderId')?.trim()
  if (!amazonOrderId) return fail('orderId query parameter is required', 400)

  const order = await findAmazonOrder(amazonOrderId)
  if (!order) return fail(`Order ${amazonOrderId} not found`, 404)

  const labels = await listLabelUploads(order.id)
  return NextResponse.json({
    ok: true,
    orderId: order.amazonOrderId,
    totalQty: totalQtyOf(order.items),
    uploaded: labels.length,
    finalized: order.workflowStatus !== 'PROCESSING',
    workflowStatus: order.workflowStatus,
    labels: serialize(labels),
  })
}
