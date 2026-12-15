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
 * Render ONE serial label onto the current page of `doc`. Layout: SKU (bold),
 * grade, a CODE128 barcode of the serial with the serial underneath, and a
 * bottom-right timestamp. When the item has a TRG ID, the serial barcode is
 * narrowed to the left and the TRG ID is printed on the right as a QR code with
 * its digits underneath. Client-only (uses <canvas> for the barcode).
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

  // ── SKU (bold, shrink to fit left of the badge) ──
  const sku = item.sku ?? ''
  doc.setFont('helvetica', 'bold'); let skuSize = 10; doc.setFontSize(skuSize)
  while (skuSize > 5.5 && doc.getTextWidth(sku) > headerRight - M) { skuSize -= 0.5; doc.setFontSize(skuSize) }
  if (sku) doc.text(sku, M, 13)

  // ── Header rule ──
  doc.setDrawColor(205); doc.setLineWidth(0.4); doc.line(M, 19, W - M, 19)

  const bodyTop = 24, bodyBot = 76

  // ── Serial QR (left) + digits underneath ──
  const qrSize = 44, qrX = M, qrY = bodyTop
  const serialQr = await QRCode.toDataURL(item.serialNumber, { margin: 0, width: qrSize * 4 })
  doc.addImage(serialQr, 'PNG', qrX, qrY, qrSize, qrSize)
  doc.setFont('courier', 'normal'); let sSize = 7; doc.setFontSize(sSize)
  while (sSize > 4 && doc.getTextWidth(item.serialNumber) > qrSize + 2) { sSize -= 0.25; doc.setFontSize(sSize) }
  doc.text(item.serialNumber, qrX + qrSize / 2, qrY + qrSize + 7, { align: 'center' })

  // ── TRG QR (far right, when present) ──
  let rightEdge = W - M
  if (hasTrg) {
    const trg = item.trgId!.trim()
    const tQ = 30, tX = W - M - tQ, tY = bodyTop + 2
    doc.setFont('helvetica', 'bold'); doc.setFontSize(5); doc.setTextColor(90)
    doc.text('TRG', tX + tQ / 2, tY - 1, { align: 'center' }); doc.setTextColor(20)
    const trgQr = await QRCode.toDataURL(trg, { margin: 0, width: tQ * 4 })
    doc.addImage(trgQr, 'PNG', tX, tY, tQ, tQ)
    doc.setFont('courier', 'normal'); let tSize = 6; doc.setFontSize(tSize)
    while (tSize > 3 && doc.getTextWidth(trg) > tQ + 10) { tSize -= 0.25; doc.setFontSize(tSize) }
    doc.text(trg, tX + tQ / 2, tY + tQ + 6, { align: 'center' })
    rightEdge = tX - 6
  }

  // ── Kit instructions — a content-hugging box, text centered ──
  if (hasKit) {
    const colX = qrX + qrSize + 8
    const colW = rightEdge - colX
    if (colW > 18) {
      const pad = 4
      const availH = bodyBot - bodyTop
      const lineH = (s: number) => s + 2
      doc.setFont('helvetica', 'normal')
      // Largest font (9→6) whose wrapped text fits the available height.
      let kSize = 9
      let lines: string[] = []
      for (; kSize >= 6; kSize -= 0.5) {
        doc.setFontSize(kSize)
        lines = doc.splitTextToSize(kit, colW - pad * 2) as string[]
        if (lines.length * lineH(kSize) <= availH - pad * 2) break
      }
      doc.setFontSize(kSize)
      const maxLines = Math.max(1, Math.floor((availH - pad * 2) / lineH(kSize)))
      const shown = lines.slice(0, maxLines)
      if (lines.length > shown.length && shown.length) {
        shown[shown.length - 1] = shown[shown.length - 1].replace(/\s*\S{0,2}$/, '…')
      }
      const textH = shown.length * lineH(kSize)
      const boxH = Math.min(availH, textH + pad * 2)
      const boxY = bodyTop + (availH - boxH) / 2
      doc.setFillColor(247, 247, 247); doc.setDrawColor(200); doc.setLineWidth(0.5)
      doc.roundedRect(colX, boxY, colW, boxH, 2.5, 2.5, 'FD')
      let ky = boxY + (boxH - textH) / 2 + kSize
      for (const ln of shown) { doc.text(ln, colX + colW / 2, ky, { align: 'center' }); ky += lineH(kSize) }
    }
  }

  // ── Footer: rule + timestamp (light gray, right) ──
  doc.setDrawColor(228); doc.setLineWidth(0.4); doc.line(M, H - 13, W - M, H - 13)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(5.5); doc.setTextColor(140)
  doc.text(timestamp, W - M, H - 5, { align: 'right' })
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
