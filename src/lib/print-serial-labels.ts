import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'
import { printPdfBase64 } from '@/lib/print-pdf'

export interface SerialLabelItem {
  serialNumber: string
  sku: string | null
  grade?: string | null
  /** Optional TRG ID — when present, printed as a small QR code (with its digits
   *  underneath) at the far right. */
  trgId?: string | null
  /** Optional kit/assembly instructions printed in the space freed by the QR. */
  kitInstructions?: string | null
}

// DYMO 30334 = 2.25" × 1.25"
const W = 2.25 * 72 // points
const H = 1.25 * 72 // points
const MARGIN = 4

export function labelTimestamp(): string {
  return new Date().toLocaleString('en-US', {
    month: '2-digit', day: '2-digit', year: '2-digit',
    hour: 'numeric', minute: '2-digit', hour12: true,
  })
}

/**
 * Render ONE serial label onto the current page of `doc`. Layout: a prominent
 * SKU with a grade badge on top, then a centered row of [serial QR + digits],
 * an optional content-hugging kit-instructions chip, and an optional TRG QR —
 * with a light timestamp bottom-right. No divider lines.
 */
export async function drawSerialLabel(doc: jsPDF, item: SerialLabelItem): Promise<void> {
  const M = 5
  const timestamp = labelTimestamp()
  const hasTrg = !!(item.trgId && item.trgId.trim())
  const kit = item.kitInstructions?.trim() || ''
  const hasKit = !!kit
  const grade = item.grade?.trim() || ''
  doc.setTextColor(20)

  // ── Grade badge (top-right, dark pill) ──
  let headerRight = W - M
  if (grade) {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9)
    const gW = Math.max(14, doc.getTextWidth(grade) + 8)
    const gX = W - M - gW, gY = 4, gH = 15
    doc.setFillColor(30, 30, 30); doc.roundedRect(gX, gY, gW, gH, 2.5, 2.5, 'F')
    doc.setTextColor(255); doc.text(grade, gX + gW / 2, gY + 10.5, { align: 'center' })
    doc.setTextColor(20)
    headerRight = gX - 4
  }

  // ── SKU (bold + prominent, shrink to fit left of the badge) ──
  const sku = item.sku ?? ''
  doc.setFont('helvetica', 'bold'); let skuSize = 13; doc.setFontSize(skuSize)
  while (skuSize > 6.5 && doc.getTextWidth(sku) > headerRight - M) { skuSize -= 0.5; doc.setFontSize(skuSize) }
  if (sku) doc.text(sku, M, 14)

  // ── Body: [serial QR + digits] [kit chip] [TRG QR], centered as one group ──
  const centerY = 52          // vertical axis the row aligns to
  const gap = 8
  const qrSize = 36           // serial QR (was 46 — trimmed so the serial digits can be larger)
  const tQ = hasTrg ? 30 : 0
  const usableW = W - 2 * M

  // Serial digits: large + bold so they're legible. The serial column may be
  // wider than the QR; shrink only as needed to leave room for the TRG QR and
  // a minimum kit chip.
  const SERIAL_MAX_FONT = 10, SERIAL_MIN_FONT = 6
  let kitReserve = 0
  if (hasKit) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
    kitReserve = gap + Math.min(44, Math.ceil(doc.getTextWidth(kit)) + 8)
  }
  const maxSerialW = usableW - (hasTrg ? gap + tQ : 0) - kitReserve
  doc.setFont('courier', 'bold'); let sSize = SERIAL_MAX_FONT; doc.setFontSize(sSize)
  while (sSize > SERIAL_MIN_FONT && doc.getTextWidth(item.serialNumber) > maxSerialW) { sSize -= 0.25; doc.setFontSize(sSize) }
  const serialColW = Math.min(maxSerialW, Math.max(qrSize, Math.ceil(doc.getTextWidth(item.serialNumber))))

  // Kit chip: hug its content (auto width + height), capped to the free width.
  let kitW = 0, kitH = 0, kitFont = 9
  let kitLines: string[] = []
  if (hasKit) {
    const pad = 4
    const lh = (s: number) => s + 2
    const maxKitW = usableW - serialColW - gap - (hasTrg ? gap + tQ : 0)
    const maxKitH = 56
    doc.setFont('helvetica', 'normal')
    for (kitFont = 9; kitFont >= 6; kitFont -= 0.5) {
      doc.setFontSize(kitFont)
      const ls = doc.splitTextToSize(kit, maxKitW - pad * 2) as string[]
      if (ls.length * lh(kitFont) + pad * 2 <= maxKitH) { kitLines = ls; break }
    }
    doc.setFontSize(kitFont)
    if (kitLines.length === 0) kitLines = doc.splitTextToSize(kit, maxKitW - pad * 2) as string[]
    const maxLines = Math.max(1, Math.floor((maxKitH - pad * 2) / lh(kitFont)))
    if (kitLines.length > maxLines) {
      kitLines = kitLines.slice(0, maxLines)
      kitLines[maxLines - 1] = kitLines[maxLines - 1].replace(/\s*\S{0,2}$/, '…')
    }
    const widest = Math.max(...kitLines.map(l => doc.getTextWidth(l)))
    kitW = Math.min(maxKitW, Math.ceil(widest) + pad * 2)
    kitH = kitLines.length * lh(kitFont) + pad * 2
  }

  const groupW = serialColW + (hasKit ? gap + kitW : 0) + (hasTrg ? gap + tQ : 0)
  let x = Math.max(M, (W - groupW) / 2)

  // Serial QR + digits (QR centered over the serial column)
  const qrY = centerY - qrSize / 2 - 3
  const serialQr = await QRCode.toDataURL(item.serialNumber, { margin: 0, width: qrSize * 4 })
  doc.addImage(serialQr, 'PNG', x + (serialColW - qrSize) / 2, qrY, qrSize, qrSize)
  doc.setFont('courier', 'bold'); doc.setFontSize(sSize)
  doc.setTextColor(0)
  doc.text(item.serialNumber, x + serialColW / 2, qrY + qrSize + 2 + sSize * 0.75, { align: 'center' })
  doc.setTextColor(20)
  x += serialColW

  // Kit chip (aligned to the QR's center)
  if (hasKit) {
    x += gap
    const qrCenterY = qrY + qrSize / 2
    const boxY = qrCenterY - kitH / 2
    doc.setFillColor(247, 247, 247); doc.setDrawColor(200); doc.setLineWidth(0.5)
    doc.roundedRect(x, boxY, kitW, kitH, 2.5, 2.5, 'FD')
    doc.setFont('helvetica', 'normal'); doc.setFontSize(kitFont)
    const lh = kitFont + 2
    let ky = boxY + (kitH - kitLines.length * lh) / 2 + kitFont
    for (const ln of kitLines) { doc.text(ln, x + kitW / 2, ky, { align: 'center' }); ky += lh }
    x += kitW
  }

  // TRG QR (aligned to the QR's center)
  if (hasTrg) {
    x += gap
    const trg = item.trgId!.trim()
    const qrCenterY = qrY + qrSize / 2
    const tY = qrCenterY - tQ / 2
    doc.setFont('helvetica', 'bold'); doc.setFontSize(5); doc.setTextColor(90)
    doc.text('TRG', x + tQ / 2, tY - 2, { align: 'center' }); doc.setTextColor(20)
    const trgQr = await QRCode.toDataURL(trg, { margin: 0, width: tQ * 4 })
    doc.addImage(trgQr, 'PNG', x, tY, tQ, tQ)
    doc.setFont('courier', 'normal'); let tSize = 6; doc.setFontSize(tSize)
    while (tSize > 3 && doc.getTextWidth(trg) > tQ + 10) { tSize -= 0.25; doc.setFontSize(tSize) }
    doc.text(trg, x + tQ / 2, tY + tQ + 6, { align: 'center' })
  }

  // ── Timestamp (light gray, bottom-right) ──
  doc.setFont('helvetica', 'normal'); doc.setFontSize(5.5); doc.setTextColor(150)
  doc.text(timestamp, W - M, H - 4, { align: 'right' })
  doc.setTextColor(20)
}

/**
 * Build a print-ready PDF of DYMO 30334 serial labels — one label per page —
 * and print it in one click. Goes straight to the configured default printer
 * via QZ Tray when available, otherwise falls back to the browser print dialog.
 * Client-only. Returns 'printer' (silent), 'dialog' (browser fallback), or 'none'.
 */
export async function printSerialLabels(items: SerialLabelItem[]): Promise<'printer' | 'dialog' | 'none'> {
  if (items.length === 0) return 'none'

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [H, W] })
  for (let idx = 0; idx < items.length; idx++) {
    if (idx > 0) doc.addPage([H, W], 'landscape')
    await drawSerialLabel(doc, items[idx])
  }

  const base64 = doc.output('datauristring').split(',')[1]
  return printPdfBase64(base64)
}
