import { fallbackNewTitle, resolveNewTitle } from '@/lib/renewed-asin-requests/title'
import { isValidUpcA, parseUpcImport, upcACheckDigit } from '@/lib/renewed-asin-requests/upc'
import { amazonCaseUrl, isRenewedAsinRequestStatus, parseAsin, parseDifferences, parseInternalSku } from '@/lib/renewed-asin-requests/types'
import { isRenewedAsinRequestsPath } from '@/lib/renewed-asin-requests/access'
import { buildRenewedAsinNoriPayload, buildRenewedAsinReplyNoriPayload, RENEWED_ASIN_NORI_ACTIONS } from '@/lib/renewed-asin-requests/nori'
import { buildRenewedAsinCaseMessage, isCaseMessageLocked } from '@/lib/renewed-asin-requests/case-message'
import {
  conversationEventBody,
  encodeAmazonMessageDetail,
  encodeSellerReplySentDetail,
  hasUnansweredAmazonReply,
  parseAmazonMessageDetail,
  parseIsoTimestamp,
  parseSellerReplySentDetail,
} from '@/lib/renewed-asin-requests/conversation'
import { NORI_RENEWED_ASIN_ACTIONS } from '@/lib/nori'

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
    expect(isRenewedAsinRequestStatus('sending_to_amazon')).toBe(true)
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

describe('Amazon case message template', () => {
  const base = {
    referenceAsin: 'B08N5WRWNW',
    referenceTitle: 'Apple iPhone 13 Pro Max, 128GB, Green - Unlocked (Renewed)',
    differences: [
      { attribute: 'Storage', referenceValue: '128GB', newValue: '256GB' },
      { attribute: 'Color', referenceValue: 'Green', newValue: 'Blue' },
    ],
    newTitle: 'Apple iPhone 13 Pro Max, 256GB, Blue - Unlocked (Renewed)',
    assignedUpc: '036000291452',
    notes: null as string | null,
    imagesFromAsin: null as string | null,
  }

  it('prefills the exact Amazon Renewed wording from the request fields', () => {
    expect(buildRenewedAsinCaseMessage(base)).toBe(
      [
        'Hello Amazon Renewed team,',
        '',
        "We would like to request for a Renewed ASIN for an Apple product that isn't in the catalog yet. It's a higher configuration of an existing Renewed ASIN.",
        '',
        'Please use the following reference ASIN as a template for the new listing as there are only minor differences in specifications as outline below:',
        '',
        'Reference ASIN: B08N5WRWNW',
        '',
        'Reference title: Apple iPhone 13 Pro Max, 128GB, Green - Unlocked (Renewed)',
        '',
        'Differences from the reference ASIN:',
        '',
        '- Storage: 128GB → 256GB',
        '- Color: Green → Blue',
        '',
        'Everything else stays the same as the reference, including the images.',
        '',
        'Requested title for the newly created ASIN:',
        'Apple iPhone 13 Pro Max, 256GB, Blue - Unlocked (Renewed)',
        '',
        'Blank UPC to associate with the new ASIN: 036000291452',
        '',
        'Please let us know if you need anything else to create this listing.',
        '',
        'Thank you,',
        'Prime Mobility',
      ].join('\n'),
    )
  })

  it('asks Amazon to copy images from another ASIN when imagesFromAsin is set', () => {
    const message = buildRenewedAsinCaseMessage({ ...base, imagesFromAsin: 'B00TESTASIN' })
    expect(message).toContain('Everything else stays the same as the reference.\nFor the images, please copy over the images from the following ASIN: B00TESTASIN')
    expect(message).not.toContain('including the images')
  })

  it('includes notes when present', () => {
    const message = buildRenewedAsinCaseMessage({ ...base, notes: 'Keyboard is US English.' })
    expect(message).toContain('Blank UPC to associate with the new ASIN: 036000291452\n\nKeyboard is US English.\n\nPlease let us know')
  })

  it('locks the editor after approval or submission', () => {
    expect(isCaseMessageLocked({ status: 'ready' })).toBe(false)
    expect(isCaseMessageLocked({ caseMessageApproved: 'Hello', status: 'ready' })).toBe(true)
    expect(isCaseMessageLocked({ amazonCaseId: '123', status: 'ready' })).toBe(true)
    expect(isCaseMessageLocked({ status: 'sending_to_amazon' })).toBe(true)
    expect(isCaseMessageLocked({ status: 'submitted_to_amazon' })).toBe(true)
  })
})

describe('case conversation', () => {
  it('keeps Amazon reply line breaks in the stored event detail', () => {
    const body = 'Hello,\n\nPlease send the UPC.\nThanks'
    const detail = encodeAmazonMessageDetail(body, '2027-01-02T01:17:00.000Z')
    expect(parseAmazonMessageDetail(detail)).toEqual({
      body,
      receivedAt: '2027-01-02T01:17:00.000Z',
    })
    expect(conversationEventBody({
      action: 'amazon_message',
      detail,
      createdAt: '2027-01-02T01:18:00.000Z',
    })).toBe(body)
  })

  it('treats a plain-text amazon_message detail as the body', () => {
    expect(parseAmazonMessageDetail('Need more photos')).toEqual({
      body: 'Need more photos',
      receivedAt: null,
    })
  })

  it('flags an unanswered Amazon reply from the latest conversation event', () => {
    const amazon = {
      action: 'amazon_message',
      detail: encodeAmazonMessageDetail('Need the invoice', '2027-01-02T01:00:00.000Z'),
      createdAt: '2027-01-02T01:00:00.000Z',
    }
    const requested = {
      action: 'seller_reply_requested',
      detail: 'Invoice attached.',
      createdAt: '2027-01-02T01:05:00.000Z',
    }
    expect(hasUnansweredAmazonReply([amazon])).toBe(true)
    expect(hasUnansweredAmazonReply([amazon, requested])).toBe(false)
    expect(hasUnansweredAmazonReply([
      requested,
      { action: 'note', detail: 'internal', createdAt: '2027-01-02T01:06:00.000Z' },
    ])).toBe(false)
  })

  it('parses seller_reply_sent metadata and ISO timestamps', () => {
    expect(parseSellerReplySentDetail(encodeSellerReplySentDetail('evt_1', '2027-01-02T02:00:00.000Z'))).toEqual({
      eventId: 'evt_1',
      sentAt: '2027-01-02T02:00:00.000Z',
    })
    expect(parseIsoTimestamp('2027-01-02T01:17:00.000Z')).toBe('2027-01-02T01:17:00.000Z')
    expect(parseIsoTimestamp('not-a-date')).toBeNull()
  })

  it('includes renewed_asin_reply in the Nori action lists', () => {
    expect(RENEWED_ASIN_NORI_ACTIONS).toContain('renewed_asin_reply')
    expect(NORI_RENEWED_ASIN_ACTIONS).toContain('renewed_asin_reply')
  })

  it('adds replyMessage and replyEventId to the Nori reply payload', () => {
    expect(buildRenewedAsinReplyNoriPayload({
      id: 'req_1',
      referenceAsin: 'B08N5WRWNW',
      referenceTitle: 'Title',
      differences: [],
      notes: null,
      assignedUpc: '036000291452',
      newTitle: 'New title',
      amazonCaseId: '1234567890',
      status: 'awaiting_seller_reply',
    }, 'Here is the invoice.', 'evt_reply_1')).toEqual(expect.objectContaining({
      amazonCaseId: '1234567890',
      replyMessage: 'Here is the invoice.',
      replyEventId: 'evt_reply_1',
      renewedAsinRequestId: 'req_1',
    }))
  })
})
