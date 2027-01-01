import { fallbackNewTitle, resolveNewTitle } from '@/lib/renewed-asin-requests/title'
import { isValidUpcA, parseUpcImport, upcACheckDigit } from '@/lib/renewed-asin-requests/upc'
import { parseAsin, parseDifferences } from '@/lib/renewed-asin-requests/types'
import { isRenewedAsinRequestsPath } from '@/lib/renewed-asin-requests/access'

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
})
