import { csBetaThreadKey, normalizeBuyerAlias, parseAmazonOrderId } from '../lib/cs-beta/parse'
import { evaluateSendGate } from '../lib/cs-beta/send-gate'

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

  afterEach(() => {
    delete process.env.CS_BETA_SEND_ENABLED
  })

  it('blocks sending unless CS_BETA_SEND_ENABLED is true', () => {
    process.env.CS_BETA_SEND_ENABLED = 'false'
    expect(evaluateSendGate(approved).ok).toBe(false)
  })

  it('blocks sample threads even when sending is enabled', () => {
    process.env.CS_BETA_SEND_ENABLED = 'true'
    expect(evaluateSendGate({ ...approved, isSample: true }).ok).toBe(false)
  })

  it('blocks unapproved threads', () => {
    process.env.CS_BETA_SEND_ENABLED = 'true'
    expect(evaluateSendGate({ ...approved, status: 'NEEDS_REVIEW' }).ok).toBe(false)
  })

  it('allows an approved non-sample thread only when sending is enabled', () => {
    process.env.CS_BETA_SEND_ENABLED = 'true'
    expect(evaluateSendGate(approved)).toEqual({ ok: true })
  })
})
