/**
 * Build and download a PDF from selected removal-case attachments — one image
 * per page (US Letter, centered, aspect-preserving). Client-side only, using
 * pdf-lib (mirrors src/lib/print-labels.ts). JPEG/PNG embed directly; other
 * image types (webp/gif/…) are converted to PNG via a canvas; PDF attachments
 * are spliced in page-by-page.
 */
import { PDFDocument } from 'pdf-lib'

export interface PdfImage {
  url: string
  filename: string
  contentType: string
}

const PAGE_W = 612 // US Letter @ 72dpi
const PAGE_H = 792
const MARGIN = 36 // 0.5 in

/** Decode arbitrary image bytes to PNG bytes via an offscreen canvas. */
async function toPngBytes(bytes: Uint8Array, contentType: string): Promise<Uint8Array> {
  const blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: contentType || 'image/png' }))
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => reject(new Error('Could not decode image'))
      im.src = blobUrl
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas not available')
    ctx.drawImage(img, 0, 0)
    const b64 = canvas.toDataURL('image/png').split(',')[1]
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } finally {
    URL.revokeObjectURL(blobUrl)
  }
}

export async function downloadImagesAsPdf(images: PdfImage[], filename: string): Promise<void> {
  const doc = await PDFDocument.create()

  for (const img of images) {
    const res = await fetch(img.url)
    if (!res.ok) throw new Error(`Failed to fetch ${img.filename} (${res.status})`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const ct = (img.contentType || '').toLowerCase()

    // A PDF attachment: copy its pages in as-is.
    if (ct === 'application/pdf') {
      const src = await PDFDocument.load(bytes)
      const pages = await doc.copyPages(src, src.getPageIndices())
      pages.forEach((p) => doc.addPage(p))
      continue
    }

    let embedded
    if (ct === 'image/jpeg' || ct === 'image/jpg') {
      embedded = await doc.embedJpg(bytes)
    } else if (ct === 'image/png') {
      embedded = await doc.embedPng(bytes)
    } else {
      // webp / gif / unknown → re-encode to PNG so pdf-lib can embed it.
      embedded = await doc.embedPng(await toPngBytes(bytes, ct))
    }

    const page = doc.addPage([PAGE_W, PAGE_H])
    const maxW = PAGE_W - MARGIN * 2
    const maxH = PAGE_H - MARGIN * 2
    const scale = Math.min(maxW / embedded.width, maxH / embedded.height)
    const w = embedded.width * scale
    const h = embedded.height * scale
    page.drawImage(embedded, { x: (PAGE_W - w) / 2, y: (PAGE_H - h) / 2, width: w, height: h })
  }

  if (doc.getPageCount() === 0) throw new Error('No pages were generated')

  const out = await doc.save()
  const url = URL.createObjectURL(new Blob([out as BlobPart], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 120_000)
}
