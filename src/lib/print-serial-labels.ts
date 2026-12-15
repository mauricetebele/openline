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
  const maxTextW = W - MARGIN * 2
  const timestamp = labelTimestamp()
  const hasTrg = !!(item.trgId && item.trgId.trim())
  const kit = item.kitInstructions?.trim() || ''
  const hasKit = !!kit

  // ── Header: SKU (bold) left, grade (bold) top-right ──
  const sku = item.sku ?? ''
  const gradeReserve = item.grade ? 26 : 0
  doc.setFont('helvetica', 'bold')
  let skuSize = 10
  doc.setFontSize(skuSize)
  while (skuSize > 5 && doc.getTextWidth(sku) > maxTextW - gradeReserve) { skuSize -= 0.5; doc.setFontSize(skuSize) }
  if (sku) doc.text(sku, MARGIN, 11)
  if (item.grade) {
    doc.setFontSize(9)
    doc.text(item.grade, W - MARGIN, 11, { align: 'right' })
  }

  // ── Serial QR (left) with the serial digits underneath ──
  const qrSize = 44
  const qrY = 17
  const serialQr = await QRCode.toDataURL(item.serialNumber, { margin: 0, width: qrSize * 4 })
  doc.addImage(serialQr, 'PNG', MARGIN, qrY, qrSize, qrSize)
  doc.setFont('courier', 'normal')
  let sSize = 7
  doc.setFontSize(sSize)
  // Keep the centered digits within the QR column so they never clip the edge.
  while (sSize > 4 && doc.getTextWidth(item.serialNumber) > qrSize + 2) { sSize -= 0.25; doc.setFontSize(sSize) }
  doc.text(item.serialNumber, MARGIN + qrSize / 2, qrY + qrSize + 7, { align: 'center' })

  // ── Far-right: TRG QR (when present) ──
  let rightEdge = W - MARGIN
  if (hasTrg) {
    const trg = item.trgId!.trim()
    const tQ = 32
    const tX = W - MARGIN - tQ
    const tY = qrY + 1
    doc.setFont('helvetica', 'bold'); doc.setFontSize(5)
    doc.text('TRG', tX + tQ / 2, tY - 1, { align: 'center' })
    const trgQr = await QRCode.toDataURL(trg, { margin: 0, width: tQ * 4 })
    doc.addImage(trgQr, 'PNG', tX, tY, tQ, tQ)
    doc.setFont('courier', 'normal')
    let tSize = 6; doc.setFontSize(tSize)
    while (tSize > 3 && doc.getTextWidth(trg) > tQ + 10) { tSize -= 0.25; doc.setFontSize(tSize) }
    doc.text(trg, tX + tQ / 2, tY + tQ + 6, { align: 'center' })
    rightEdge = tX - 5
  }

  // ── Kit instructions — value only, in a little box in the freed space ──
  if (hasKit) {
    const boxX = MARGIN + qrSize + 6
    const boxW = rightEdge - boxX
    const boxY = qrY
    const boxH = qrSize + 7
    if (boxW > 16) {
      const pad = 3
      doc.setFont('helvetica', 'normal')
      // Largest font (down to 5pt) whose wrapped text fits the box height.
      let kSize = 7
      let lines: string[] = []
      const lineH = (s: number) => s + 1.5
      for (; kSize >= 5; kSize -= 0.5) {
        doc.setFontSize(kSize)
        lines = doc.splitTextToSize(kit, boxW - pad * 2) as string[]
        if (lines.length * lineH(kSize) <= boxH - pad * 2) break
      }
      doc.setFontSize(kSize)
      const maxLines = Math.max(1, Math.floor((boxH - pad * 2) / lineH(kSize)))
      const shown = lines.slice(0, maxLines)
      if (lines.length > shown.length && shown.length) {
        shown[shown.length - 1] = shown[shown.length - 1].replace(/\s*\S{0,2}$/, '…')
      }
      doc.setDrawColor(120)
      doc.setLineWidth(0.5)
      doc.roundedRect(boxX, boxY, boxW, boxH, 2, 2, 'S')
      let ky = boxY + pad + kSize
      for (const ln of shown) { doc.text(ln, boxX + pad, ky); ky += lineH(kSize) }
    }
  }

  // ── Timestamp bottom-left ──
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(6)
  doc.text(timestamp, MARGIN, H - 4)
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
