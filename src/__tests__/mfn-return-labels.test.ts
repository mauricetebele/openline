/**
 * Unit tests for MFN Needs Label helpers: JPEG from stored PNG, generate
 * validation, and row status derivation. No DB.
 */
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import {
  deriveMfnReturnLabelStatus,
  deriveNeedsLabelArchiveTag,
  isNeedsLabelIgnored,
  isSellerReturnTrackingStale,
  JPEG_UNAVAILABLE,
  jpegFromStoredReturnLabel,
  upsTrackUrl,
  validateGenerateInput,
} from '@/lib/mfn-return-labels'

function pngBase64(width: number, height: number, rgba: [number, number, number, number] = [10, 20, 30, 255]) {
  const png = new PNG({ width, height })
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = rgba[0]
    png.data[i * 4 + 1] = rgba[1]
    png.data[i * 4 + 2] = rgba[2]
    png.data[i * 4 + 3] = rgba[3]
  }
  return PNG.sync.write(png).toString('base64')
}

describe('jpegFromStoredReturnLabel', () => {
  it('converts the stored PNG in labelImageData to JPEG', () => {
    const result = jpegFromStoredReturnLabel({
      id: 'lbl_1',
      trackingNumber: '1Z999',
      labelData: Buffer.from('%PDF-1.4 fake').toString('base64'),
      labelImageData: pngBase64(4, 6),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file.contentType).toBe('image/jpeg')
    expect(result.file.fileName).toBe('return-label-1Z999.jpg')
    const bytes = Buffer.from(result.file.contentBase64, 'base64')
    expect(bytes[0]).toBe(0xff)
    expect(bytes[1]).toBe(0xd8)
    const decoded = jpeg.decode(bytes)
    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(6)
  })

  it('rotates a landscape PNG to portrait', () => {
    const result = jpegFromStoredReturnLabel({
      id: 'lbl_1',
      trackingNumber: '1Z999',
      labelImageData: pngBase64(6, 4),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const decoded = jpeg.decode(Buffer.from(result.file.contentBase64, 'base64'))
    expect(decoded.width).toBe(4)
    expect(decoded.height).toBe(6)
  })

  it('returns a stored JPEG as-is', () => {
    const jpegBytes = jpeg.encode({
      data: Buffer.alloc(4 * 4 * 4, 255),
      width: 4,
      height: 4,
    }, 92).data
    const b64 = Buffer.from(jpegBytes).toString('base64')
    const result = jpegFromStoredReturnLabel({ id: 'lbl_1', trackingNumber: '1Z999', labelImageData: b64 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file.contentBase64).toBe(b64)
    expect(result.file.contentType).toBe('image/jpeg')
  })

  it('errors clearly when labelImageData is missing', () => {
    const result = jpegFromStoredReturnLabel({
      id: 'lbl_1',
      trackingNumber: '1Z999',
      labelData: Buffer.from('%PDF-1.4 fake').toString('base64'),
    })
    expect(result).toEqual({ ok: false, error: JPEG_UNAVAILABLE })
  })
})

describe('validateGenerateInput', () => {
  const base = {
    shipFromName: 'Jane Buyer',
    shipFromAddress1: '1 Main St',
    shipFromCity: 'Austin',
    shipFromState: 'TX',
    shipFromPostal: '78701',
    serviceCode: '03',
    weightValue: 2.5,
    length: 10,
    width: 8,
    height: 4,
  }

  it('accepts a complete payload', () => {
    const r = validateGenerateInput(base)
    expect(r.ok).toBe(true)
  })

  it('requires positive numeric weight and dimensions', () => {
    expect(validateGenerateInput({ ...base, weightValue: 0 }).ok).toBe(false)
    expect(validateGenerateInput({ ...base, length: '' }).ok).toBe(false)
    expect(validateGenerateInput({ ...base, width: -1 }).ok).toBe(false)
    expect(validateGenerateInput({ ...base, height: 'abc' }).ok).toBe(false)
  })

  it('requires the buyer ship-from address', () => {
    expect(validateGenerateInput({ ...base, shipFromAddress1: '  ' }).ok).toBe(false)
  })
})

describe('deriveMfnReturnLabelStatus', () => {
  it('walks the Needs Label statuses', () => {
    expect(deriveMfnReturnLabelStatus({})).toBe('needs_label')
    expect(deriveMfnReturnLabelStatus({ sellerReturnLabelId: 'lbl' })).toBe('label_generated')
    expect(deriveMfnReturnLabelStatus({ sellerReturnLabelId: 'lbl', noriStatus: 'pending' })).toBe('nori_uploading')
    expect(deriveMfnReturnLabelStatus({ sellerReturnLabelId: 'lbl', noriStatus: 'error' })).toBe('upload_failed')
    expect(deriveMfnReturnLabelStatus({ sellerReturnLabelId: 'lbl', noriStatus: 'done' })).toBe('uploaded')
    expect(deriveMfnReturnLabelStatus({ sellerReturnLabelUploadedAt: new Date() })).toBe('uploaded')
  })
})

describe('deriveNeedsLabelArchiveTag', () => {
  it('derives Label Uploaded from sellerReturnLabelUploadedAt without a backfill column', () => {
    expect(deriveNeedsLabelArchiveTag({ sellerReturnLabelUploadedAt: new Date() })).toBe('label_uploaded')
    expect(deriveNeedsLabelArchiveTag({ noriStatus: 'done' })).toBe('label_uploaded')
    expect(deriveNeedsLabelArchiveTag({ needsLabelArchivedStatus: 'label_uploaded' })).toBe('label_uploaded')
  })

  it('tags ignored rows and lets a later upload win', () => {
    expect(deriveNeedsLabelArchiveTag({ needsLabelArchivedStatus: 'ignored' })).toBe('ignored')
    expect(deriveNeedsLabelArchiveTag({ needsLabelIgnoredAt: new Date() })).toBe('ignored')
    expect(deriveNeedsLabelArchiveTag({
      needsLabelArchivedStatus: 'ignored',
      sellerReturnLabelUploadedAt: new Date(),
    })).toBe('label_uploaded')
  })

  it('leaves active Needs Label rows untagged', () => {
    expect(deriveNeedsLabelArchiveTag({})).toBeNull()
    expect(isNeedsLabelIgnored({ needsLabelArchivedStatus: 'ignored' })).toBe(true)
    expect(isNeedsLabelIgnored({
      needsLabelArchivedStatus: 'ignored',
      sellerReturnLabelUploadedAt: new Date(),
    })).toBe(false)
  })
})

describe('seller return tracking helpers', () => {
  it('builds the UPS track URL and treats missing/old checks as stale', () => {
    expect(upsTrackUrl('1Z999AA10123456784')).toBe('https://www.ups.com/track?tracknum=1Z999AA10123456784')
    expect(isSellerReturnTrackingStale(null)).toBe(true)
    expect(isSellerReturnTrackingStale(new Date())).toBe(false)
    expect(isSellerReturnTrackingStale(new Date(Date.now() - 7 * 60 * 60 * 1000))).toBe(true)
  })
})
