/**
 * Server-side pick-list PDF (jsPDF) for emailing. Mirrors the on-screen /
 * printed pick list: one row per aggregated SKU+grade with qty, location/bin,
 * and a check box. US Letter, paginated.
 */
import { jsPDF } from 'jspdf'

export interface PickPdfItem {
  sku: string | null
  grade: string | null
  totalQty: number
  bins: { bin: string; qty: number }[]
  locations: { warehouse: string; location: string; qty: number }[]
}

export interface PickPdfMeta {
  generatedAt: string
  showLocations: boolean
  orderCount: number
}

export function generatePickListPdf(items: PickPdfItem[], meta: PickPdfMeta): Buffer {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 40
  const totalUnits = items.reduce((s, i) => s + i.totalQty, 0)

  // Columns
  const colSku = M
  const colGrade = 250
  const colQty = 310
  const colLoc = 360
  const colChk = W - M - 14
  const locWidth = colChk - colLoc - 12

  function header() {
    doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(17, 17, 17)
    doc.text('PICK LIST', M, M + 6)
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(90, 90, 90)
    doc.text(meta.generatedAt, W - M, M - 4, { align: 'right' })
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(50, 50, 50)
    doc.text(`${items.length} SKU${items.length !== 1 ? 's' : ''} · ${totalUnits} unit${totalUnits !== 1 ? 's' : ''} · ${meta.orderCount} order${meta.orderCount !== 1 ? 's' : ''}`, W - M, M + 8, { align: 'right' })
    doc.setDrawColor(17, 17, 17); doc.setLineWidth(1.5)
    doc.line(M, M + 18, W - M, M + 18)
    // column headers
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(90, 90, 90)
    doc.text('SKU', colSku, M + 34)
    doc.text('GRADE', colGrade, M + 34)
    doc.text('QTY', colQty, M + 34)
    if (meta.showLocations) doc.text('LOCATION', colLoc, M + 34)
    doc.text('✓', colChk, M + 34)
    doc.setDrawColor(209, 213, 219); doc.setLineWidth(0.5)
    doc.line(M, M + 40, W - M, M + 40)
    return M + 54
  }

  function locText(it: PickPdfItem): string {
    if (!meta.showLocations) return ''
    const parts: string[] = []
    for (const r of it.locations) parts.push(`${r.warehouse} / ${r.location}${it.locations.length > 1 ? ` (x${r.qty})` : ''}`)
    if (it.bins.length) parts.push('Bin: ' + it.bins.map(b => (b.qty > 1 ? `${b.bin} (x${b.qty})` : b.bin)).join(', '))
    return parts.join('\n') || '—'
  }

  let y = header()

  for (const it of items) {
    const loc = locText(it)
    const locLines = meta.showLocations && loc ? doc.splitTextToSize(loc, locWidth) as string[] : ['']
    const rowH = Math.max(20, locLines.length * 11 + 8)

    if (y + rowH > H - M) { doc.addPage(); y = header() }

    doc.setFont('courier', 'bold'); doc.setFontSize(11); doc.setTextColor(0, 0, 0)
    doc.text(it.sku ?? '—', colSku, y + 9)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(55, 65, 81)
    doc.text(it.grade ?? '—', colGrade, y + 9)
    doc.setFontSize(11); doc.setTextColor(0, 0, 0)
    doc.text(String(it.totalQty), colQty, y + 9)
    if (meta.showLocations) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(55, 48, 163)
      doc.text(locLines, colLoc, y + 8)
    }
    // check box
    doc.setDrawColor(150, 150, 150); doc.setLineWidth(0.75)
    doc.rect(colChk, y + 1, 11, 11)

    y += rowH
    doc.setDrawColor(243, 244, 246); doc.setLineWidth(0.5)
    doc.line(M, y - 4, W - M, y - 4)
  }

  return Buffer.from(doc.output('arraybuffer'))
}
