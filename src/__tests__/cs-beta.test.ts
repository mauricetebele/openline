import { csBetaThreadKey, normalizeBuyerAlias, parseAmazonOrderId } from '../lib/cs-beta/parse'
import { evaluateSendGate } from '../lib/cs-beta/send-gate'
import {
  CS_BETA_OUTBOUND_MAX_TOTAL_BYTES,
  normalizeOutboundContentType,
  validateOutboundAttachments,
} from '../lib/cs-beta/attachments'
import { buildCsBetaReplyMime } from '../lib/cs-beta/mime'

describe('cs beta parse', () => {
  it('extracts an Amazon order id from subject or body', () => {
    expect(parseAmazonOrderId(null, 'Question about 111-1234567-1234567')).toBe('111-1234567-1234567')
    expect(parseAmazonOrderId('111-1234567-1234567')).toBe('111-1234567-1234567')
    expect(parseAmazonOrderId(null, 'pre-sale question')).toBeNull()
  })

  it('normalizes buyer aliases and groups threads by order + buyer', () => {
    expect(normalizeBuyerAlias('Jane Buyer <abc+uuid@marketplace.amazon.com>')).toBe('abc+uuid@marketplace.amazon.com')
    expect(csBetaThreadKey({
      amazonOrderId: '111-1234567-1234567',
      buyerAlias: 'ABC+uuid@marketplace.amazon.com',
    })).toBe('order:111-1234567-1234567|buyer:abc+uuid@marketplace.amazon.com')
    expect(csBetaThreadKey({
      amazonOrderId: null,
      buyerAlias: 'abc@marketplace.amazon.com',
      gmailThreadId: 'thr1',
    })).toBe('gmail:thr1|buyer:abc@marketplace.amazon.com')
  })
})

describe('cs beta send gate', () => {
  const approved = {
    status: 'APPROVED',
    isSample: false,
    approvedResponse: 'Hello',
    replyToAddress: 'buyer@marketplace.amazon.com',
  }

  it('allows an approved real thread without a separate send switch', () => {
    expect(evaluateSendGate(approved)).toEqual({ ok: true })
  })

  it('blocks sample threads', () => {
    expect(evaluateSendGate({ ...approved, isSample: true }).ok).toBe(false)
  })

  it('blocks rejected and unapproved threads', () => {
    expect(evaluateSendGate({ ...approved, status: 'NEEDS_REVIEW' }).ok).toBe(false)
    expect(evaluateSendGate({ ...approved, status: 'REJECTED' }).ok).toBe(false)
  })

  it('blocks a reply that was already sent', () => {
    expect(evaluateSendGate({ ...approved, status: 'SENT' }).ok).toBe(false)
    expect(evaluateSendGate({ ...approved, alreadySent: true }).ok).toBe(false)
  })

  it('allows a retry after a failed send', () => {
    expect(evaluateSendGate({ ...approved, status: 'SEND_FAILED' })).toEqual({ ok: true })
  })
})

describe('cs beta outbound attachments', () => {
  it('accepts common buyer-safe types and infers them from the filename', () => {
    expect(normalizeOutboundContentType('label.PDF', '')).toBe('application/pdf')
    expect(validateOutboundAttachments([
      { filename: 'return-label.pdf', contentType: 'application/pdf', size: 1200 },
      { filename: 'photo.jpg', contentType: 'image/jpeg', size: 800 },
    ])).toEqual({ ok: true })
  })

  it('rejects disallowed types and totals over 10 MB', () => {
    expect(validateOutboundAttachments([
      { filename: 'notes.exe', contentType: 'application/octet-stream', size: 100 },
    ]).ok).toBe(false)
    expect(validateOutboundAttachments(
      [{ filename: 'big.pdf', contentType: 'application/pdf', size: 6 * 1024 * 1024 }],
      [{ size: 5 * 1024 * 1024 }],
    )).toEqual({
      ok: false,
      error: 'Attachments exceed the 10 MB total limit for Gmail and Amazon buyer messages.',
    })
    expect(CS_BETA_OUTBOUND_MAX_TOTAL_BYTES).toBe(10 * 1024 * 1024)
  })

  it('builds a multipart Gmail reply that includes the queued files', () => {
    const mime = buildCsBetaReplyMime({
      from: 'Maximus <maximus@openline.us>',
      to: 'buyer@marketplace.amazon.com',
      subject: 'Re: Order question',
      body: 'Here is your return label.',
      inReplyTo: '<abc@amazon>',
      attachments: [{
        filename: 'return-label.pdf',
        contentType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-sample').toString('base64'),
        size: 11,
      }],
    })
    expect(mime).toContain('Content-Type: multipart/mixed;')
    expect(mime).toContain('Content-Disposition: attachment; filename="return-label.pdf"')
    expect(mime).toContain('To: buyer@marketplace.amazon.com')
    expect(mime).toContain(Buffer.from('%PDF-sample').toString('base64'))
  })
})
