/**
 * Reformat an arbitrary shipping-label PDF (e.g. an Amazon "Buy Shipping"
 * letter-size download) into a clean 4×6" thermal-printer page.
 *
 * Strategy: auto-detect the label's actual content region on the source page
 * (images + text), crop to it, rotate if landscape, and scale it to fill a
 * 288×432pt (4×6") page. Works regardless of where the label sits on the page.
 *
 * Runs server-side (Node). pdfjs is loaded lazily so it never reaches the
 * client bundle; a Promise.withResolvers polyfill keeps pdfjs 5.x working on
 * Node < 22 (Vercel).
 */
import { PDFDocument, degrees } from 'pdf-lib'

// pdfjs 5.x uses Promise.withResolvers (Node 22+). Polyfill for older runtimes.
if (typeof (Promise as unknown as { withResolvers?: unknown }).withResolvers !== 'function') {
  ;(Promise as unknown as { withResolvers: () => unknown }).withResolvers = function () {
    let resolve!: (v?: unknown) => void, reject!: (e?: unknown) => void
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
  }
}

const PT_4x6_W = 288 // 4"
const PT_4x6_H = 432 // 6"

interface BBox { left: number; bottom: number; right: number; top: number; pageW: number; pageH: number }

/** Detect the bounding box (PDF points, origin bottom-left) of all drawn
 *  content (images + text) on page 1 of the given PDF. */
async function detectContentBBox(bytes: Uint8Array): Promise<BBox> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const doc = await pdfjs.getDocument({
    // pdfjs takes ownership of (and detaches) the `data` buffer, so pass a copy
    // — the caller reuses the original bytes with pdf-lib afterwards.
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
  }).promise
  const page = await doc.getPage(1)
  const { width, height } = page.getViewport({ scale: 1 })

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  const grow = (x0: number, y0: number, x1: number, y1: number) => {
    minX = Math.min(minX, x0); minY = Math.min(minY, y0)
    maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1)
  }

  // Text extent
  const tc = await page.getTextContent()
  for (const it of tc.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>) {
    if (!it.str || !it.str.trim() || !it.transform) continue
    const x = it.transform[4], y = it.transform[5]
    grow(x, y, x + (it.width || 0), y + (it.height || Math.abs(it.transform[3] || 8)))
  }

  // Image extent — track the CTM through the operator list
  const ops = await page.getOperatorList()
  const OPS = pdfjs.OPS
  let ctm = [1, 0, 0, 1, 0, 0]
  const stack: number[][] = []
  const mul = (a: number[], b: number[]) => [
    a[0]*b[0]+a[2]*b[1], a[1]*b[0]+a[3]*b[1],
    a[0]*b[2]+a[2]*b[3], a[1]*b[2]+a[3]*b[3],
    a[0]*b[4]+a[2]*b[5]+a[4], a[1]*b[4]+a[3]*b[5]+a[5],
  ]
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i] as number[]
    if (fn === OPS.save) stack.push(ctm.slice())
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0]
    else if (fn === OPS.transform) ctm = mul(ctm, args)
    else if (
      fn === OPS.paintImageXObject || fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintInlineImageXObject || fn === OPS.paintImageXObjectRepeat
    ) {
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]]
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]]
      grow(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))
    }
  }

  if (!isFinite(minX) || !isFinite(minY) || maxX <= minX || maxY <= minY) {
    throw new Error('Could not detect a label region in this PDF')
  }
  // Small padding, clamped to the page
  const pad = 2
  return {
    left:   Math.max(0, minX - pad),
    bottom: Math.max(0, minY - pad),
    right:  Math.min(width, maxX + pad),
    top:    Math.min(height, maxY + pad),
    pageW: width, pageH: height,
  }
}

/**
 * Convert a shipping-label PDF into a single-page 4×6" PDF.
 * @returns the reformatted PDF as a Uint8Array.
 */
export async function reformatPdfTo4x6(srcBytes: Uint8Array): Promise<Uint8Array> {
  const bbox = await detectContentBBox(srcBytes)
  const cropW = bbox.right - bbox.left
  const cropH = bbox.top - bbox.bottom

  const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true })
  const outDoc = await PDFDocument.create()
  const embedded = await outDoc.embedPage(srcDoc.getPage(0), {
    left: bbox.left, bottom: bbox.bottom, right: bbox.right, top: bbox.top,
  })
  const page = outDoc.addPage([PT_4x6_W, PT_4x6_H])

  const landscape = cropW > cropH
  if (!landscape) {
    const scale = Math.min(PT_4x6_W / cropW, PT_4x6_H / cropH)
    const w = cropW * scale, h = cropH * scale
    page.drawPage(embedded, { x: (PT_4x6_W - w) / 2, y: (PT_4x6_H - h) / 2, width: w, height: h })
  } else {
    // Rotate the crop 90° so a landscape label fills the portrait 4×6 page.
    const scale = Math.min(PT_4x6_W / cropH, PT_4x6_H / cropW)
    const w = cropW * scale, h = cropH * scale
    page.drawPage(embedded, {
      x: (PT_4x6_W + h) / 2, y: (PT_4x6_H - w) / 2,
      width: w, height: h, rotate: degrees(90),
    })
  }

  return outDoc.save()
}

/** Merge several single-page 4×6 PDFs (base64) into one multi-page 4×6 PDF. */
export async function mergeLabelPdfs(base64Pdfs: string[]): Promise<Uint8Array> {
  const out = await PDFDocument.create()
  for (const b64 of base64Pdfs) {
    const bytes = Uint8Array.from(Buffer.from(b64, 'base64'))
    const src = await PDFDocument.load(bytes)
    const pages = await out.copyPages(src, src.getPageIndices())
    pages.forEach(p => out.addPage(p))
  }
  return out.save()
}
