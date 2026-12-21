/**
 * Shared save + finalize logic for uploaded shipping labels (OrderLabelUpload).
 *
 * Used by BOTH the user-authed manual route (POST /api/orders/[orderId]/upload-label)
 * and the Nori callback (POST /api/nori/labels) so behavior is identical:
 *
 *   1. Each input file is ONE label. PDFs are used as-is; PNG/JPEG are first
 *      wrapped into a single-page PDF (pdf-lib). Anything else is skipped.
 *   2. Duplicates are skipped per order — same sha256 of the ORIGINAL bytes, or
 *      the same trackingNumber when one is given.
 *   3. The PDF is reformatted to a 4×6 page (reformatPdfTo4x6) and stored as a
 *      base64 row with the next free sequence number.
 *   4. Uploads are capped at the order's total quantity; extras are skipped.
 *   5. When uploads reach the required count, all labels are merged into the
 *      order's OrderLabel (carrier 'Amazon Buy Shipping') and the order advances
 *      to AWAITING_VERIFICATION. The required count is the order's total qty,
 *      unless Nori declared `labelsNeeded` (Amazon shipped the units on fewer
 *      packages than the qty) — then min(labelsNeeded, totalQty). labelsNeeded
 *      is stored as an AuditEvent ('label_labels_needed') and honored by later
 *      Nori uploads for the order; manual uploads ignore it (see shouldFinalizeLabels).
 *
 * Steps 2/4/5 re-run inside a transaction holding a row lock on the order, so
 * concurrent uploads (e.g. Nori posting labels in parallel) can't exceed the
 * qty cap, collide on sequence numbers, or double-finalize.
 */
import { createHash } from 'crypto'
import { PDFDocument } from 'pdf-lib'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { reformatPdfTo4x6, mergeLabelPdfs } from '@/lib/labels/reformat-4x6'

export type LabelSource = 'manual' | 'nori'

export interface LabelInput {
  fileName: string | null
  /** Original uploaded bytes (PDF, PNG or JPEG). */
  bytes: Uint8Array
  trackingNumber?: string | null
  carrier?: string | null
  /** Shipping cost paid for this label, if known. */
  cost?: number | null
}

export type SkipCode = 'duplicate' | 'qty_full' | 'unsupported' | 'invalid' | 'not_unshipped'

export interface SkippedLabel { fileName: string | null; reason: string; code: SkipCode }

export interface LabelUploadRow {
  id: string
  sequence: number
  fileName: string | null
  trackingNumber: string | null
  carrier: string | null
  contentHash: string | null
  source: string | null
  requestId: string | null
  cost: number | null
  createdAt: Date
}

export interface SaveLabelsResult {
  saved: number
  skipped: SkippedLabel[]
  uploaded: number
  totalQty: number
  finalized: boolean
  /** Effective number of labels required to finalize (= totalQty when no labelsNeeded is known). */
  labelsNeeded: number
  labels: LabelUploadRow[]
}

export const LABELS_NEEDED_ACTION = 'label_labels_needed'

/** Labels required to finalize: min(labelsNeeded, totalQty) when known, else totalQty. */
export const requiredLabelCount = (totalQty: number, labelsNeeded: number | null) =>
  labelsNeeded != null ? Math.min(labelsNeeded, totalQty) : totalQty

/**
 * Pure finalize decision. Finalize when at least one upload exists and the
 * uploaded count meets the required count. Normally this call must have saved
 * something (so a no-op re-post doesn't finalize); when a labelsNeeded is
 * known (declared now or stored) a re-post that only hit duplicates still
 * finalizes if the existing uploads already meet the required count.
 */
export function shouldFinalizeLabels(p: {
  uploaded: number; saved: number; totalQty: number; labelsNeeded: number | null
}): boolean {
  if (p.uploaded <= 0 || p.uploaded < requiredLabelCount(p.totalQty, p.labelsNeeded)) return false
  return p.saved > 0 || p.labelsNeeded != null
}

/** Most recent labelsNeeded Nori declared for this (internal) order, or null. */
export async function storedLabelsNeeded(
  orderId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<number | null> {
  const ev = await db.auditEvent.findFirst({
    where: { entityType: 'order', entityId: orderId, action: LABELS_NEEDED_ACTION },
    orderBy: { timestamp: 'desc' },
    select: { after: true },
  })
  const v = (ev?.after as { labelsNeeded?: unknown } | null)?.labelsNeeded
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null
}

export const LABEL_ROW_SELECT = {
  id: true, sequence: true, fileName: true, trackingNumber: true, carrier: true,
  contentHash: true, source: true, requestId: true, cost: true, createdAt: true,
} as const

export const totalQtyOf = (items: { quantityOrdered: number | null }[]) =>
  items.reduce((s, i) => s + (i.quantityOrdered ?? 0), 0)

export async function listLabelUploads(orderId: string): Promise<LabelUploadRow[]> {
  const rows = await prisma.orderLabelUpload.findMany({
    where: { orderId },
    orderBy: { sequence: 'asc' },
    select: LABEL_ROW_SELECT,
  })
  // Decimal → number for JSON.
  return rows.map(r => ({ ...r, cost: r.cost != null ? Number(r.cost) : null }))
}

type FileKind = 'pdf' | 'png' | 'jpeg'

/** Sniff the file type from magic bytes (client-supplied MIME types are unreliable). */
export function sniffKind(b: Uint8Array): FileKind | null {
  // %PDF may be preceded by a little junk; PDF readers scan the first 1 KB.
  const head = Buffer.from(b.subarray(0, 1024)).toString('latin1')
  if (head.includes('%PDF-')) return 'pdf'
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  return null
}

/** Wrap a PNG/JPEG into a single-page PDF sized to the image (1px = 1pt). */
async function imageToPdf(bytes: Uint8Array, kind: 'png' | 'jpeg'): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const img = kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes)
  const page = doc.addPage([img.width, img.height])
  page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height })
  return doc.save()
}

const clean = (s: string | null | undefined) => (typeof s === 'string' && s.trim() ? s.trim() : null)
const normTracking = (s: string | null) => (s ? s.replace(/\s+/g, '').toUpperCase() : null)

interface Prepared {
  fileName: string | null
  trackingNumber: string | null
  carrier: string | null
  cost: number | null
  contentHash: string
  labelData: string // base64 reformatted 4×6 PDF
}

export async function saveLabelUploads(
  orderId: string,
  inputs: LabelInput[],
  opts: {
    source: LabelSource
    requestId?: string | null
    /** Nori only: validated (1..totalQty) count of packages Amazon actually used. */
    labelsNeeded?: number | null
    amazonOrderId?: string | null
  },
): Promise<SaveLabelsResult> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, shipTracking: true, items: { select: { quantityOrdered: true } } },
  })
  if (!order) throw new Error(`Order ${orderId} not found`)
  const totalQty = totalQtyOf(order.items)
  const requestId = clean(opts.requestId ?? null)
  const skipped: SkippedLabel[] = []

  // ── Pre-check (cheap, outside the lock) so we don't reformat obvious dupes ──
  const before = await prisma.orderLabelUpload.findMany({
    where: { orderId },
    select: { contentHash: true, trackingNumber: true },
  })
  const seenHash = new Set(before.map(u => u.contentHash).filter((h): h is string => !!h))
  const seenTrk = new Set(before.map(u => normTracking(u.trackingNumber)).filter((t): t is string => !!t))
  let room = totalQty - before.length

  const prepared: Prepared[] = []
  for (const input of inputs) {
    const fileName = clean(input.fileName)
    const trackingNumber = clean(input.trackingNumber)
    const carrier = clean(input.carrier)
    const cost = input.cost != null && !isNaN(Number(input.cost)) ? Number(input.cost) : null
    if (!input.bytes || input.bytes.length === 0) {
      skipped.push({ fileName, reason: 'Empty file', code: 'invalid' }); continue
    }
    const contentHash = createHash('sha256').update(input.bytes).digest('hex')
    const trk = normTracking(trackingNumber)
    if (seenHash.has(contentHash)) {
      skipped.push({ fileName, reason: 'Duplicate: this exact file is already attached to the order', code: 'duplicate' }); continue
    }
    if (trk && seenTrk.has(trk)) {
      skipped.push({ fileName, reason: `Duplicate: tracking ${trackingNumber} is already attached to the order`, code: 'duplicate' }); continue
    }
    if (room <= 0) {
      skipped.push({ fileName, reason: `All ${totalQty} label(s) already uploaded for this order`, code: 'qty_full' }); continue
    }
    const kind = sniffKind(input.bytes)
    if (!kind) {
      skipped.push({ fileName, reason: 'Unsupported file type (expected PDF, PNG or JPEG)', code: 'unsupported' }); continue
    }
    try {
      const pdf = kind === 'pdf' ? input.bytes : await imageToPdf(input.bytes, kind)
      const out = await reformatPdfTo4x6(pdf)
      prepared.push({ fileName, trackingNumber, carrier, cost, contentHash, labelData: Buffer.from(out).toString('base64') })
      seenHash.add(contentHash)
      if (trk) seenTrk.add(trk)
      room--
    } catch (e) {
      skipped.push({
        fileName,
        reason: `Could not reformat this ${kind.toUpperCase()} to a 4×6 label: ${e instanceof Error ? e.message : 'invalid file'}`,
        code: 'invalid',
      })
    }
  }

  // ── Authoritative insert + finalize under a row lock on the order ──────────
  const { saved, finalized, labelsNeeded } = await prisma.$transaction(async tx => {
    const locked = await tx.$queryRaw<{ workflowStatus: string }[]>`
      SELECT "workflowStatus"::text AS "workflowStatus" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`

    // labelsNeeded: declared by this call (recorded for later calls) or the
    // stored value. Only Nori uploads use it; manual uploads keep totalQty.
    let needed: number | null = null
    if (opts.source === 'nori') {
      if (opts.labelsNeeded != null) {
        needed = opts.labelsNeeded
        await tx.auditEvent.create({
          data: {
            entityType: 'order', entityId: orderId, action: LABELS_NEEDED_ACTION, actorLabel: 'nori',
            after: { labelsNeeded: needed, amazonOrderId: opts.amazonOrderId ?? null, requestId },
          },
        })
      } else {
        needed = await storedLabelsNeeded(orderId, tx)
      }
    }
    const labelsNeeded = requiredLabelCount(totalQty, needed)

    if (locked[0]?.workflowStatus !== 'PROCESSING') {
      for (const p of prepared) skipped.push({ fileName: p.fileName, reason: 'Order is no longer Unshipped', code: 'not_unshipped' })
      return { saved: 0, finalized: false, labelsNeeded }
    }

    const existing = await tx.orderLabelUpload.findMany({
      where: { orderId },
      select: { sequence: true, contentHash: true, trackingNumber: true },
    })
    const hashes = new Set(existing.map(u => u.contentHash).filter(Boolean))
    const trks = new Set(existing.map(u => normTracking(u.trackingNumber)).filter(Boolean))
    const usedSeq = new Set(existing.map(u => u.sequence))
    let count = existing.length
    let saved = 0

    for (const p of prepared) {
      const trk = normTracking(p.trackingNumber)
      if (hashes.has(p.contentHash) || (trk && trks.has(trk))) {
        skipped.push({ fileName: p.fileName, reason: 'Duplicate: already attached to the order', code: 'duplicate' }); continue
      }
      if (count >= totalQty) {
        skipped.push({ fileName: p.fileName, reason: `All ${totalQty} label(s) already uploaded for this order`, code: 'qty_full' }); continue
      }
      // Lowest free sequence (fills gaps left by deleted uploads).
      let sequence = 1
      while (usedSeq.has(sequence)) sequence++
      await tx.orderLabelUpload.create({
        data: {
          orderId, labelData: p.labelData, trackingNumber: p.trackingNumber, sequence,
          fileName: p.fileName, carrier: p.carrier, contentHash: p.contentHash,
          requestId, source: opts.source, cost: p.cost,
        },
      })
      usedSeq.add(sequence); hashes.add(p.contentHash); if (trk) trks.add(trk)
      count++; saved++
    }

    // Finalize when every label is in: merge → OrderLabel → advance to verification.
    // (The upload cap above stays at totalQty; once the required count is met
    // the order leaves PROCESSING and further uploads are rejected anyway.)
    if (!shouldFinalizeLabels({ uploaded: count, saved, totalQty, labelsNeeded: needed })) {
      return { saved, finalized: false, labelsNeeded }
    }

    const uploads = await tx.orderLabelUpload.findMany({
      where: { orderId },
      orderBy: { sequence: 'asc' },
      select: { labelData: true, trackingNumber: true, carrier: true, cost: true, sequence: true },
    })
    const mergedB64 = Buffer.from(await mergeLabelPdfs(uploads.map(u => u.labelData))).toString('base64')
    const trackings = uploads.map(u => u.trackingNumber).filter(Boolean) as string[]
    const labelTracking = trackings.length ? Array.from(new Set(trackings)).join(', ') : (order.shipTracking || 'MANUAL UPLOAD')
    const costs = uploads.map(u => (u.cost != null ? Number(u.cost) : null)).filter((c): c is number => c != null)
    const totalCost = costs.length ? costs.reduce((s, c) => s + c, 0) : null

    await tx.orderLabel.upsert({
      where:  { orderId },
      create: {
        orderId, trackingNumber: labelTracking, labelData: mergedB64,
        labelFormat: 'pdf', carrier: 'Amazon Buy Shipping', isTest: false, shipmentCost: totalCost,
      },
      update: {
        trackingNumber: labelTracking, labelData: mergedB64, labelFormat: 'pdf',
        carrier: 'Amazon Buy Shipping', shipmentCost: totalCost,
      },
    })
    // Per-label packages (tracking + cost) so they show in the order view's
    // "All Tracking & Label Costs" section and the manifest. Rebuild from the
    // uploads (the source of truth for these orders).
    await tx.orderShipmentPackage.deleteMany({ where: { orderId, sequence: { in: uploads.map(u => u.sequence) } } })
    for (const u of uploads) {
      if (!u.trackingNumber) continue
      await tx.orderShipmentPackage.create({
        data: {
          orderId, carrier: u.carrier || 'Amazon Buy Shipping',
          trackingNumber: u.trackingNumber, cost: u.cost ?? null, sequence: u.sequence,
        },
      })
    }
    await tx.order.update({
      where: { id: orderId },
      data: { workflowStatus: 'AWAITING_VERIFICATION', manualShipCost: totalCost },
    })
    return { saved, finalized: true, labelsNeeded }
  }, { timeout: 30_000, maxWait: 10_000 })

  const labels = await listLabelUploads(orderId)
  return { saved, skipped, uploaded: labels.length, totalQty, finalized, labelsNeeded, labels }
}
