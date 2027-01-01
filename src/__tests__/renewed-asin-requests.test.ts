import { fallbackNewTitle, resolveNewTitle } from '@/lib/renewed-asin-requests/title'
import { isValidUpcA, parseUpcImport, upcACheckDigit } from '@/lib/renewed-asin-requests/upc'
import { amazonCaseUrl, isRenewedAsinRequestStatus, parseAsin, parseDifferences, parseInternalSku } from '@/lib/renewed-asin-requests/types'
import { isRenewedAsinRequestsPath } from '@/lib/renewed-asin-requests/access'
import { buildRenewedAsinNoriPayload } from '@/lib/renewed-asin-requests/nori'

describe('UPC-A validation', () => {
  it('accepts a known valid UPC-A and rejects a bad check digit', () => {
    expect(upcACheckDigit('03600029145')).toBe(2)
    expect(isValidUpcA('036000291452')).toBe(true)
    expect(isValidUpcA('036000291453')).toBe(false)
    expect(isValidUpcA('123')).toBe(false)
  })

  it('parses pasted lines and CSV, skipping headers, invalid rows, and duplicates', () => {
    const parsed = parseUpcImport(`
upc
036000291452
036000291452
0360-0029-1452
123456789013
not-a-upc
`)
    expect(parsed.valid).toEqual(['036000291452'])
    expect(parsed.duplicatesInFile).toEqual(['036000291452', '036000291452'])
    expect(parsed.invalid.map(r => r.raw)).toEqual(expect.arrayContaining(['123456789013', 'not-a-upc']))
  })
})

describe('title fallback', () => {
  const reference = 'Apple iPhone 13 Pro Max, 128GB, Green - Unlocked (Renewed)'

  it('swaps reference values for new values in the reference title', () => {
    expect(fallbackNewTitle(reference, [
      { attribute: 'Storage', referenceValue: '128GB', newValue: '256GB' },
      { attribute: 'Color', referenceValue: 'Green', newValue: 'Blue' },
    ])).toBe('Apple iPhone 13 Pro Max, 256GB, Blue - Unlocked (Renewed)')
  })

  it('matches spaced storage values', () => {
    expect(fallbackNewTitle('iPad 128 GB Wi-Fi', [
      { attribute: 'Storage', referenceValue: '128GB', newValue: '256GB' },
    ])).toBe('iPad 256GB Wi-Fi')
  })

  it('never returns a blank title when a reference title exists', () => {
    expect(resolveNewTitle({
      newTitle: '  ',
      proposedTitle: null,
      referenceTitle: reference,
      differences: [],
    })).toBe(reference)
  })
})

describe('request helpers', () => {
  it('parses ASINs from raw ids and Amazon URLs', () => {
    expect(parseAsin('b08n5wrwnw')).toBe('B08N5WRWNW')
    expect(parseAsin('https://www.amazon.com/dp/B08N5WRWNW')).toBe('B08N5WRWNW')
    expect(parseAsin('short')).toBeNull()
  })

  it('drops empty difference rows', () => {
    expect(parseDifferences([
      { attribute: 'Storage', referenceValue: '128GB', newValue: '256GB' },
      { attribute: '', referenceValue: '', newValue: '' },
    ])).toHaveLength(1)
  })

  it('recognizes admin Renewed ASIN request paths', () => {
    expect(isRenewedAsinRequestsPath('/renewed-asin-requests/upcs')).toBe(true)
    expect(isRenewedAsinRequestsPath('/api/blank-upcs')).toBe(true)
    expect(isRenewedAsinRequestsPath('/renewed-asin-lookup')).toBe(false)
  })

  it('accepts awaiting_seller_reply as a request status', () => {
    expect(isRenewedAsinRequestStatus('awaiting_seller_reply')).toBe(true)
    expect(isRenewedAsinRequestStatus('submitted_to_amazon')).toBe(true)
    expect(isRenewedAsinRequestStatus('unknown')).toBe(false)
  })

  it('builds a Seller Central case URL from the Amazon case ID', () => {
    expect(amazonCaseUrl('1234567890')).toBe(
      'https://sellercentral.amazon.com/cu/case-dashboard/view-case?caseID=1234567890',
    )
  })

  it('includes imagesFromAsin in the Nori webhook payload', () => {
    expect(buildRenewedAsinNoriPayload({
      id: 'req_1',
      referenceAsin: 'B08N5WRWNW',
      referenceTitle: 'Title',
      differences: [],
      notes: null,
      assignedUpc: '036000291452',
      newTitle: 'New title',
      imagesFromAsin: 'B00TESTASIN',
    }).imagesFromAsin).toBe('B00TESTASIN')

    expect(buildRenewedAsinNoriPayload({
      id: 'req_1',
      referenceAsin: 'B08N5WRWNW',
      referenceTitle: 'Title',
      differences: [],
      notes: null,
      assignedUpc: null,
      newTitle: null,
    }).imagesFromAsin).toBeNull()
  })

  it('includes amazonCaseId, status, and internalSku in the Nori webhook payload', () => {
    expect(buildRenewedAsinNoriPayload({
      id: 'req_1',
      referenceAsin: 'B08N5WRWNW',
      referenceTitle: 'Title',
      differences: [],
      notes: null,
      assignedUpc: '036000291452',
      newTitle: 'New title',
      amazonCaseId: '1234567890',
      status: 'awaiting_seller_reply',
      internalSku: 'SKU-100',
    })).toEqual(expect.objectContaining({
      amazonCaseId: '1234567890',
      status: 'awaiting_seller_reply',
      internalSku: 'SKU-100',
    }))

    expect(buildRenewedAsinNoriPayload({
      id: 'req_1',
      referenceAsin: 'B08N5WRWNW',
      referenceTitle: 'Title',
      differences: [],
      notes: null,
      assignedUpc: null,
      newTitle: null,
    })).toEqual(expect.objectContaining({
      amazonCaseId: null,
      status: null,
      internalSku: null,
    }))
  })

  it('trims Internal SKU and treats blanks as empty', () => {
    expect(parseInternalSku('  SKU-100  ')).toBe('SKU-100')
    expect(parseInternalSku('   ')).toBeNull()
    expect(parseInternalSku(null)).toBeNull()
  })
})
