/**
 * MFN Needs Label — generate a UPS return label via the existing return-label
 * service, store it on the MFN return, and dispatch Nori to upload it in
 * Seller Central.
 *
 * The existing return-label feature stores the PDF in ReturnLabel.labelData and
 * the raw UPS PNG in ReturnLabel.labelImageData. JPEG download in that feature
 * is in-browser; this helper turns the stored PNG into the JPEG Amazon needs.
 */
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import { prisma } from '@/lib/prisma'
import { generateReturnLabel, getCarrierStatus, RETURN_ADDRESS, UPS_SERVICES, type ReturnLabelRequest } from '@/lib/ups-tracking'
import { sendNoriAction, type NoriSendResult } from '@/lib/nori'

export const MFN_RETURN_LABEL_NORI_ACTION = 'mfn_return_label_upload' as const

export const DEFAULT_APP_URL = 'https://openlinemobility.vercel.app'

export type MfnReturnLabelUiStatus =
  | 'needs_label'
  | 'label_generated'
  | 'nori_uploading'
  | 'uploaded'
  | 'upload_failed'

export interface StoredReturnLabelFile {
  contentBase64: string
  contentType: string
  fileName: string
}

export interface MfnReturnLabelRowFields {
  id: string
  orderId: string
  rmaId: string | null
  trackingNumber: string | null
  sellerReturnLabelId: string | null
  sellerReturnTracking: string | null
  sellerReturnCarrier: string | null
  sellerReturnLabelGeneratedAt: Date | string | null
  sellerReturnLabelUploadedAt: Date | string | null
  sellerReturnLabelNoriRequestId: string | null
  sellerReturnLabelUploadNote: string | null
}

export const JPEG_UNAVAILABLE =
  'JPEG label is not available. The return-label feature stores a PNG in labelImageData for JPEG download; none was found on this label.'

function stripDataUrl(s: string): string {
  const comma = s.startsWith('data:') ? s.indexOf(',') : -1
  return comma >= 0 ? s.slice(comma + 1) : s
}

function sniffKind(buf: Buffer): 'jpeg' | 'png' | 'other' {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg'
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  return 'other'
}

function compositeOnWhite(png: PNG): { data: Buffer; width: number; height: number } {
  const { width, height, data } = png
  const out = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    const a = data[o + 3] / 255
    out[o] = Math.round(data[o] * a + 255 * (1 - a))
    out[o + 1] = Math.round(data[o + 1] * a + 255 * (1 - a))
    out[o + 2] = Math.round(data[o + 2] * a + 255 * (1 - a))
    out[o + 3] = 255
  }
  return { data: out, width, height }
}

/** Rotate 90° clockwise so a landscape UPS PNG becomes a portrait 4×6 label. */
function rotateClockwise(img: { data: Buffer; width: number; height: number }) {
  const { width, height, data } = img
  const outW = height
  const outH = width
  const out = Buffer.alloc(outW * outH * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4
      const dx = height - 1 - y
      const dy = x
      const dst = (dy * outW + dx) * 4
      out[dst] = data[src]
      out[dst + 1] = data[src + 1]
      out[dst + 2] = data[src + 2]
      out[dst + 3] = data[src + 3]
    }
  }
  return { data: out, width: outW, height: outH }
}

/**
 * JPEG for Seller Central / Nori. Reads ReturnLabel.labelImageData (the PNG
 * the existing return-label feature keeps for its JPEG download). Returns a
 * JPEG only — never the PDF. Errors when that PNG is missing.
 */
export function jpegFromStoredReturnLabel(label: Record<string, unknown>):
  | { ok: true; file: StoredReturnLabelFile }
  | { ok: false; error: string } {
  const tracking = typeof label.trackingNumber === 'string' ? label.trackingNumber : null
  const id = typeof label.id === 'string' ? label.id : 'label'
  const stem = `return-label-${tracking || id}`
  const raw = typeof label.labelImageData === 'string' ? label.labelImageData.trim() : ''
  if (!raw) return { ok: false, error: JPEG_UNAVAILABLE }

  const bytes = Buffer.from(stripDataUrl(raw), 'base64')
  const kind = sniffKind(bytes)
  if (kind === 'jpeg') {
    return {
      ok: true,
      file: { contentBase64: bytes.toString('base64'), contentType: 'image/jpeg', fileName: `${stem}.jpg` },
    }
  }
  if (kind !== 'png') {
    return { ok: false, error: 'Stored label image is not a PNG or JPEG, so a JPEG cannot be produced.' }
  }

  try {
    const png = PNG.sync.read(bytes)
    let rgba = compositeOnWhite(png)
    if (rgba.width > rgba.height) rgba = rotateClockwise(rgba)
    const encoded = jpeg.encode({ data: rgba.data, width: rgba.width, height: rgba.height }, 92)
    return {
      ok: true,
      file: {
        contentBase64: Buffer.from(encoded.data).toString('base64'),
        contentType: 'image/jpeg',
        fileName: `${stem}.jpg`,
      },
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? `Could not create JPEG: ${err.message}` : 'Could not create JPEG' }
  }
}

export function appBaseUrl(origin?: string | null): string {
  return (process.env.NEXT_PUBLIC_APP_URL || origin || DEFAULT_APP_URL).replace(/\/+$/, '')
}

export function noriMfnReturnLabelUrl(returnId: string, origin?: string | null): string {
  return `${appBaseUrl(origin)}/api/nori/mfn-return-labels/${encodeURIComponent(returnId)}`
}

export function warehouseReturnAddress() {
  return {
    name: RETURN_ADDRESS.name,
    line1: RETURN_ADDRESS.line1,
    line2: RETURN_ADDRESS.line2,
    city: RETURN_ADDRESS.city,
    state: RETURN_ADDRESS.state,
    postal: RETURN_ADDRESS.postal,
    country: RETURN_ADDRESS.country,
  }
}

export function deriveMfnReturnLabelStatus(row: {
  sellerReturnLabelId?: string | null
  sellerReturnLabelUploadedAt?: Date | string | null
  noriStatus?: string | null
}): MfnReturnLabelUiStatus {
  if (row.sellerReturnLabelUploadedAt) return 'uploaded'
  if (row.noriStatus === 'done') return 'uploaded'
  if (row.noriStatus === 'pending') return 'nori_uploading'
  if (row.noriStatus === 'error') return 'upload_failed'
  if (row.sellerReturnLabelId) return 'label_generated'
  return 'needs_label'
}

export type NeedsLabelArchiveTag = 'ignored' | 'label_uploaded'

export const NEEDS_LABEL_TRACKING_STALE_MS = 6 * 60 * 60 * 1000
export const NEEDS_LABEL_TRACKING_AUTO_REFRESH_LIMIT = 8
export const NEEDS_LABEL_TRACKING_AUTO_REFRESH_COOLDOWN_MS = 60_000

/**
 * Archive tag for a Needs Label row. Uploaded wins over ignored so a successful
 * Nori PATCH always lands as Label Uploaded. 'label_uploaded' is derived from
 * sellerReturnLabelUploadedAt (or nori done) — existing uploaded rows appear
 * in the archive without a backfill.
 */
export function deriveNeedsLabelArchiveTag(row: {
  needsLabelArchivedStatus?: string | null
  needsLabelIgnoredAt?: Date | string | null
  sellerReturnLabelUploadedAt?: Date | string | null
  noriStatus?: string | null
}): NeedsLabelArchiveTag | null {
  if (
    row.sellerReturnLabelUploadedAt
    || row.needsLabelArchivedStatus === 'label_uploaded'
    || row.noriStatus === 'done'
  ) {
    return 'label_uploaded'
  }
  if (row.needsLabelArchivedStatus === 'ignored' || row.needsLabelIgnoredAt) return 'ignored'
  return null
}

export function isNeedsLabelIgnored(row: {
  needsLabelArchivedStatus?: string | null
  needsLabelIgnoredAt?: Date | string | null
  sellerReturnLabelUploadedAt?: Date | string | null
}): boolean {
  if (row.sellerReturnLabelUploadedAt) return false
  return row.needsLabelArchivedStatus === 'ignored' || Boolean(row.needsLabelIgnoredAt)
}

export function isSellerReturnTrackingStale(
  checkedAt: Date | string | null | undefined,
  now = Date.now(),
): boolean {
  if (!checkedAt) return true
  const t = checkedAt instanceof Date ? checkedAt.getTime() : new Date(checkedAt).getTime()
  if (Number.isNaN(t)) return true
  return now - t > NEEDS_LABEL_TRACKING_STALE_MS
}

export function upsTrackUrl(trackingNumber: string): string {
  return `https://www.ups.com/track?tracknum=${encodeURIComponent(trackingNumber)}`
}

export function isPositiveNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

export function parsePositiveNumber(v: unknown): number | null {
  if (typeof v === 'number') return isPositiveNumber(v) ? v : null
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    return isPositiveNumber(n) ? n : null
  }
  return null
}

export interface GenerateMfnReturnLabelInput {
  shipFromName: string
  shipFromAddress1: string
  shipFromAddress2?: string
  shipFromCity: string
  shipFromState: string
  shipFromPostal: string
  shipFromCountry?: string
  serviceCode: string
  weightValue: number
  length: number
  width: number
  height: number
  upsCredentialId?: string
}

export function validateGenerateInput(body: Record<string, unknown>): { ok: true; data: GenerateMfnReturnLabelInput } | { ok: false; error: string } {
  const shipFromName = String(body.shipFromName ?? '').trim()
  const shipFromAddress1 = String(body.shipFromAddress1 ?? '').trim()
  const shipFromAddress2 = String(body.shipFromAddress2 ?? '').trim()
  const shipFromCity = String(body.shipFromCity ?? '').trim()
  const shipFromState = String(body.shipFromState ?? '').trim()
  const shipFromPostal = String(body.shipFromPostal ?? '').trim()
  const shipFromCountry = String(body.shipFromCountry ?? 'US').trim() || 'US'
  const serviceCode = String(body.serviceCode ?? '').trim()
  const weightValue = parsePositiveNumber(body.weightValue)
  const length = parsePositiveNumber(body.length)
  const width = parsePositiveNumber(body.width)
  const height = parsePositiveNumber(body.height)
  const upsCredentialId = typeof body.upsCredentialId === 'string' && body.upsCredentialId.trim()
    ? body.upsCredentialId.trim()
    : undefined

  if (!shipFromName || !shipFromAddress1 || !shipFromCity || !shipFromState || !shipFromPostal) {
    return { ok: false, error: 'Ship-from address fields are required' }
  }
  if (!serviceCode) return { ok: false, error: 'Service code is required' }
  if (!UPS_SERVICES.some(s => s.code === serviceCode)) return { ok: false, error: 'Unknown UPS service' }
  if (weightValue == null) return { ok: false, error: 'Weight (lb) is required and must be a positive number' }
  if (length == null || width == null || height == null) {
    return { ok: false, error: 'Dimensions L × W × H (in) are required and must be positive numbers' }
  }

  return {
    ok: true,
    data: {
      shipFromName, shipFromAddress1, shipFromAddress2, shipFromCity, shipFromState, shipFromPostal, shipFromCountry,
      serviceCode, weightValue, length, width, height, upsCredentialId,
    },
  }
}

export async function loadStoredReturnLabel(labelId: string) {
  // Full row so labelImageData (the PNG used for JPEG) is included.
  return prisma.returnLabel.findUnique({ where: { id: labelId } })
}

export async function lookupBuyerAddress(amazonOrderId: string) {
  const order = await prisma.order.findFirst({
    where: { amazonOrderId },
    select: {
      amazonOrderId: true,
      shipToName: true,
      shipToAddress1: true,
      shipToAddress2: true,
      shipToCity: true,
      shipToState: true,
      shipToPostal: true,
      shipToCountry: true,
    },
  })
  if (!order) return null
  return {
    amazonOrderId: order.amazonOrderId,
    name: order.shipToName ?? '',
    address1: order.shipToAddress1 ?? '',
    address2: order.shipToAddress2 ?? '',
    city: order.shipToCity ?? '',
    state: order.shipToState ?? '',
    postal: order.shipToPostal ?? '',
    country: order.shipToCountry ?? 'US',
  }
}

export async function latestNoriJobForReturn(returnId: string) {
  return prisma.noriRequest.findFirst({
    where: { action: MFN_RETURN_LABEL_NORI_ACTION, orderId: returnId },
    orderBy: { createdAt: 'desc' },
  })
}

export async function dispatchMfnReturnLabelUpload(opts: {
  returnId: string
  amazonOrderId: string
  rmaId: string | null
  trackingNumber: string
  buyerName: string
  origin?: string | null
}): Promise<NoriSendResult> {
  const pending = await prisma.noriRequest.findFirst({
    where: {
      action: MFN_RETURN_LABEL_NORI_ACTION,
      orderId: opts.returnId,
      status: 'pending',
      createdAt: { gte: new Date(Date.now() - 15 * 60_000) },
    },
    orderBy: { createdAt: 'desc' },
  })
  if (pending) return { ok: true, request: pending, httpStatus: 200 }

  return sendNoriAction(
    MFN_RETURN_LABEL_NORI_ACTION,
    { mfnReturnId: opts.returnId },
    {
      returnId: opts.returnId,
      amazonOrderId: opts.amazonOrderId,
      rmaId: opts.rmaId,
      returnRequestId: opts.rmaId,
      trackingNumber: opts.trackingNumber,
      carrier: 'UPS',
      labelUrl: noriMfnReturnLabelUrl(opts.returnId, opts.origin),
      buyerName: opts.buyerName,
    },
  )
}

export async function generateAndStoreMfnReturnLabel(
  returnId: string,
  input: GenerateMfnReturnLabelInput,
): Promise<
  | { ok: true; returnLabelId: string; trackingNumber: string; shipmentCost: string | null }
  | { ok: false; error: string; httpStatus: number }
> {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true, orderId: true, rmaId: true, trackingNumber: true,
      sellerReturnLabelId: true, sellerReturnLabelUploadedAt: true,
      needsLabelArchivedStatus: true, needsLabelIgnoredAt: true,
    },
  })
  if (!row) return { ok: false, error: 'Return not found', httpStatus: 404 }
  if (isNeedsLabelIgnored(row)) {
    return { ok: false, error: 'This return is ignored. Restore it from Archived before generating a label.', httpStatus: 409 }
  }
  if (row.sellerReturnLabelUploadedAt || row.trackingNumber) {
    return { ok: false, error: 'This return already has a tracking number', httpStatus: 409 }
  }
  if (row.sellerReturnLabelId) {
    return { ok: false, error: 'A return label already exists for this return. Re-send it to Nori instead of generating again.', httpStatus: 409 }
  }

  const req: ReturnLabelRequest = {
    shipFromName: input.shipFromName,
    shipFromAddress1: input.shipFromAddress1,
    shipFromAddress2: input.shipFromAddress2 ?? '',
    shipFromCity: input.shipFromCity,
    shipFromState: input.shipFromState,
    shipFromPostal: input.shipFromPostal,
    shipFromCountry: input.shipFromCountry || 'US',
    serviceCode: input.serviceCode,
    weightValue: input.weightValue,
    weightUnit: 'LBS',
    length: input.length,
    width: input.width,
    height: input.height,
    dimUnit: 'IN',
    description: 'Return Shipment',
    referenceNumber: row.orderId,
  }

  let result
  try {
    result = await generateReturnLabel(req, input.upsCredentialId)
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error ? err.message : 'Label generation failed', httpStatus: 500 }
  }

  const serviceLabel = UPS_SERVICES.find(s => s.code === input.serviceCode)?.label ?? input.serviceCode
  const saved = await prisma.returnLabel.create({
    data: {
      amazonOrderId: row.orderId,
      shipFromName: input.shipFromName,
      shipFromAddress1: input.shipFromAddress1,
      shipFromCity: input.shipFromCity,
      shipFromState: input.shipFromState,
      shipFromPostal: input.shipFromPostal,
      shipFromCountry: input.shipFromCountry || 'US',
      serviceCode: input.serviceCode,
      serviceLabel,
      weightValue: input.weightValue,
      weightUnit: 'LBS',
      trackingNumber: result.trackingNumber,
      shipmentId: result.shipmentId,
      labelData: result.labelBase64,
      labelImageData: result.labelImageBase64 ?? null,
      shipmentCost: result.shipmentCost ? parseFloat(result.shipmentCost) : null,
      currency: result.currency ?? 'USD',
      upsCredentialId: input.upsCredentialId ?? null,
    },
  })

  const claimed = await prisma.mFNReturn.updateMany({
    where: { id: returnId, sellerReturnLabelId: null, trackingNumber: null },
    data: {
      sellerReturnLabelId: saved.id,
      sellerReturnTracking: result.trackingNumber,
      sellerReturnCarrier: 'UPS',
      sellerReturnLabelGeneratedAt: new Date(),
    },
  })
  if (claimed.count === 0) {
    return { ok: false, error: 'A return label already exists for this return. Re-send it to Nori instead of generating again.', httpStatus: 409 }
  }

  return {
    ok: true,
    returnLabelId: saved.id,
    trackingNumber: result.trackingNumber,
    shipmentCost: result.shipmentCost ?? null,
  }
}

export async function markMfnReturnLabelUploaded(
  returnId: string,
  opts: { uploadedAt?: Date | null; note?: string | null } = {},
) {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true,
      sellerReturnLabelId: true,
      sellerReturnTracking: true,
      sellerReturnCarrier: true,
      trackingNumber: true,
    },
  })
  if (!row) return null
  if (!row.sellerReturnLabelId && !row.sellerReturnTracking) return { error: 'No generated label on this return' as const }

  const uploadedAt = opts.uploadedAt ?? new Date()
  const tracking = row.sellerReturnTracking || row.trackingNumber
  const updated = await prisma.mFNReturn.update({
    where: { id: returnId },
    data: {
      sellerReturnLabelUploadedAt: uploadedAt,
      sellerReturnLabelUploadNote: opts.note ?? undefined,
      needsLabelArchivedStatus: 'label_uploaded',
      ...(tracking && !row.trackingNumber ? { trackingNumber: tracking } : {}),
      ...(!row.trackingNumber ? { returnCarrier: row.sellerReturnCarrier || 'UPS' } : {}),
    },
  })
  return { row: updated }
}

export async function ignoreNeedsLabelReturn(returnId: string, ignoredBy: string) {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true,
      sellerReturnLabelUploadedAt: true,
      needsLabelArchivedStatus: true,
      needsLabelIgnoredAt: true,
      needsLabelIgnoredBy: true,
    },
  })
  if (!row) return { ok: false as const, error: 'Return not found', httpStatus: 404 }
  if (row.sellerReturnLabelUploadedAt || row.needsLabelArchivedStatus === 'label_uploaded') {
    return { ok: false as const, error: 'This return already has an uploaded label', httpStatus: 409 }
  }
  if (isNeedsLabelIgnored(row)) {
    return { ok: true as const, row, alreadyIgnored: true }
  }
  const updated = await prisma.mFNReturn.update({
    where: { id: returnId },
    data: {
      needsLabelArchivedStatus: 'ignored',
      needsLabelIgnoredAt: new Date(),
      needsLabelIgnoredBy: ignoredBy,
    },
  })
  return { ok: true as const, row: updated, alreadyIgnored: false }
}

export async function restoreNeedsLabelReturn(returnId: string) {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true,
      sellerReturnLabelUploadedAt: true,
      needsLabelArchivedStatus: true,
      needsLabelIgnoredAt: true,
    },
  })
  if (!row) return { ok: false as const, error: 'Return not found', httpStatus: 404 }
  if (row.sellerReturnLabelUploadedAt || row.needsLabelArchivedStatus === 'label_uploaded') {
    return { ok: false as const, error: 'Uploaded labels stay in Archived', httpStatus: 409 }
  }
  if (!isNeedsLabelIgnored(row)) {
    return { ok: false as const, error: 'This return is not ignored', httpStatus: 409 }
  }
  const updated = await prisma.mFNReturn.update({
    where: { id: returnId },
    data: {
      needsLabelArchivedStatus: null,
      needsLabelIgnoredAt: null,
      needsLabelIgnoredBy: null,
    },
  })
  return { ok: true as const, row: updated }
}

export async function refreshSellerReturnTracking(returnId: string) {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true,
      sellerReturnTracking: true,
      trackingNumber: true,
      sellerReturnLabelUploadedAt: true,
      needsLabelArchivedStatus: true,
    },
  })
  if (!row) return { ok: false as const, error: 'Return not found', httpStatus: 404 }
  const tracking = row.sellerReturnTracking || row.trackingNumber
  if (!tracking) return { ok: false as const, error: 'No tracking number on this return', httpStatus: 400 }
  const nori = await latestNoriJobForReturn(returnId)
  if (deriveNeedsLabelArchiveTag({ ...row, noriStatus: nori?.status ?? null }) !== 'label_uploaded') {
    return { ok: false as const, error: 'Tracking refresh is only available after the label is uploaded', httpStatus: 409 }
  }

  try {
    const result = await getCarrierStatus(tracking)
    const checkedAt = new Date()
    const updated = await prisma.mFNReturn.update({
      where: { id: returnId },
      data: {
        sellerReturnTrackingStatus: result.status,
        sellerReturnTrackingCheckedAt: checkedAt,
      },
    })
    return {
      ok: true as const,
      trackingNumber: tracking,
      sellerReturnTrackingStatus: updated.sellerReturnTrackingStatus,
      sellerReturnTrackingCheckedAt: updated.sellerReturnTrackingCheckedAt,
    }
  } catch (err: unknown) {
    return {
      ok: false as const,
      error: err instanceof Error ? err.message : 'Tracking lookup failed',
      httpStatus: 422,
    }
  }
}

export async function serializeNeedsLabelStatus(returnId: string) {
  const row = await prisma.mFNReturn.findUnique({
    where: { id: returnId },
    select: {
      id: true, orderId: true, rmaId: true, trackingNumber: true,
      sellerReturnLabelId: true, sellerReturnTracking: true, sellerReturnCarrier: true,
      sellerReturnLabelGeneratedAt: true, sellerReturnLabelUploadedAt: true,
      sellerReturnLabelNoriRequestId: true, sellerReturnLabelUploadNote: true,
    },
  })
  if (!row) return null
  const nori = row.sellerReturnLabelNoriRequestId
    ? await prisma.noriRequest.findUnique({ where: { id: row.sellerReturnLabelNoriRequestId } })
    : await latestNoriJobForReturn(returnId)
  const status = deriveMfnReturnLabelStatus({
    sellerReturnLabelId: row.sellerReturnLabelId,
    sellerReturnLabelUploadedAt: row.sellerReturnLabelUploadedAt,
    noriStatus: nori?.status ?? null,
  })
  return { row, nori, status }
}
