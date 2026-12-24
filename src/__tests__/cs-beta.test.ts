import { csBetaThreadKey, normalizeBuyerAlias, parseAmazonOrderId } from '../lib/cs-beta/parse'
import { currentReplyAlreadySent, evaluateSendGate } from '../lib/cs-beta/send-gate'
import {
  CS_BETA_OUTBOUND_MAX_TOTAL_BYTES,
  normalizeOutboundContentType,
  validateOutboundAttachments,
} from '../lib/cs-beta/attachments'
import { buildCsBetaReplyMime } from '../lib/cs-beta/mime'
import { createHmac } from 'crypto'
import {
  CS_BETA_INGEST_COOLDOWN_MS,
  buildCsBetaIngestBody,
  finishCsBetaIngest,
  readCsBetaIngestWebhookConfig,
  resetCsBetaIngestGateForTests,
  signCsBetaIngestBody,
  triggerCsBetaIngestWebhook,
  tryBeginCsBetaIngest,
} from '../lib/cs-beta/ingest-now'
import {
  CS_BETA_REWRITE_STALE_MS,
  buildCsBetaRewriteBody,
  isCsBetaRewritePending,
  readCsBetaRewriteWebhookConfig,
  signCsBetaRewriteBody,
  triggerCsBetaRewriteWebhook,
} from '../lib/cs-beta/rewrite'
import {
  detectCsBetaLanguage,
  englishViewCaption,
  isEnglishLanguageLabel,
  languageDisplayName,
  resolveCsBetaResponseLanguage,
  shouldOfferCsBetaEnglishTranslate,
} from '../lib/cs-beta/language'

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

  it('allows sending a later turn when the prior SENT attempt is not for this reply', () => {
    expect(evaluateSendGate({ ...approved, alreadySent: false })).toEqual({ ok: true })
  })
})

describe('cs beta current-reply idempotency', () => {
  const firstInbound = '2026-12-22T19:10:00.000Z'
  const firstSent = '2026-12-22T19:23:17.853Z'
  const followUpInbound = '2026-12-22T19:33:22.000Z'
  const secondSent = '2026-12-22T19:53:10.000Z'
  const thirdInbound = '2026-12-22T20:10:00.000Z'

  it('blocks a duplicate send of the same approved reply', () => {
    expect(currentReplyAlreadySent({
      latestInboundAt: firstInbound,
      lastSentAt: firstSent,
    })).toBe(true)
    expect(evaluateSendGate({
      status: 'APPROVED',
      isSample: false,
      approvedResponse: 'Hello',
      replyToAddress: 'buyer@marketplace.amazon.com',
      alreadySent: true,
    }).ok).toBe(false)
  })

  it('allows a second reply after a new inbound buyer message on the same thread', () => {
    expect(currentReplyAlreadySent({
      latestInboundAt: followUpInbound,
      lastSentAt: firstSent,
    })).toBe(false)
    expect(evaluateSendGate({
      status: 'APPROVED',
      isSample: false,
      approvedResponse: 'Follow-up reply',
      replyToAddress: 'buyer@marketplace.amazon.com',
      alreadySent: false,
    })).toEqual({ ok: true })
  })

  it('allows a third turn after another inbound message', () => {
    expect(currentReplyAlreadySent({
      latestInboundAt: thirdInbound,
      lastSentAt: secondSent,
    })).toBe(false)
  })

  it('allows recovery of an APPROVED thread whose SENT attempt was for an earlier inbound', () => {
    const alreadySent = currentReplyAlreadySent({
      latestInboundAt: followUpInbound,
      lastSentAt: firstSent,
    })
    expect(alreadySent).toBe(false)
    expect(evaluateSendGate({
      status: 'APPROVED',
      isSample: false,
      approvedResponse: 'Edited follow-up reply',
      replyToAddress: 'buyer@marketplace.amazon.com',
      alreadySent,
    })).toEqual({ ok: true })
  })

  it('treats a thread with no inbound as already sent when a SENT attempt exists', () => {
    expect(currentReplyAlreadySent({ lastSentAt: firstSent })).toBe(true)
    expect(currentReplyAlreadySent({ latestInboundAt: firstInbound })).toBe(false)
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
    expect(mime).toContain('Content-Type: multipart/alternative;')
    expect(mime).toContain('Content-Disposition: attachment; filename="return-label.pdf"')
    expect(mime).toContain('To: buyer@marketplace.amazon.com')
    expect(mime).toContain('In-Reply-To: <abc@amazon>')
    expect(mime).toContain('References: <abc@amazon>')
    expect(mime).toContain(Buffer.from('%PDF-sample').toString('base64'))
  })
})

describe('cs beta on-demand ingest', () => {
  afterEach(() => {
    resetCsBetaIngestGateForTests()
  })

  it('requires both ingest webhook env vars', () => {
    expect(readCsBetaIngestWebhookConfig({}).ok).toBe(false)
    expect(readCsBetaIngestWebhookConfig({
      MAXIMUS_CS_BETA_INGEST_WEBHOOK_URL: 'https://example.test/ingest',
    }).ok).toBe(false)
    expect(readCsBetaIngestWebhookConfig({
      MAXIMUS_CS_BETA_INGEST_WEBHOOK_SECRET: 'secret',
    }).ok).toBe(false)
    expect(readCsBetaIngestWebhookConfig({
      MAXIMUS_CS_BETA_INGEST_WEBHOOK_URL: 'https://example.test/ingest',
      MAXIMUS_CS_BETA_INGEST_WEBHOOK_SECRET: 'secret',
    })).toEqual({
      ok: true,
      url: 'https://example.test/ingest',
      secret: 'secret',
    })
  })

  it('builds the ingest payload and signs it Stripe-style', () => {
    const requestedAt = new Date('2026-12-22T17:00:00.000Z')
    const body = buildCsBetaIngestBody('admin@openline.us', requestedAt)
    expect(JSON.parse(body)).toEqual({
      event: 'cs_beta.ingest_requested',
      requestedBy: 'admin@openline.us',
      requestedAt: '2026-12-22T17:00:00.000Z',
    })

    const header = signCsBetaIngestBody('webhook-secret', body, requestedAt.getTime())
    const t = Math.floor(requestedAt.getTime() / 1000)
    const v1 = createHmac('sha256', 'webhook-secret').update(`${t}.${body}`).digest('hex')
    expect(header).toBe(`t=${t},v1=${v1}`)
  })

  it('posts a signed webhook and treats 2xx as success', async () => {
    const fetchImpl = jest.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('POST')
      expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
      const signature = (init?.headers as Record<string, string>)['X-Openline-Signature']
      expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/)
      expect(JSON.parse(String(init?.body)).event).toBe('cs_beta.ingest_requested')
      return new Response('{}', { status: 202 })
    }) as unknown as typeof fetch

    const result = await triggerCsBetaIngestWebhook({
      url: 'https://example.test/ingest',
      secret: 'webhook-secret',
      requestedBy: 'admin@openline.us',
      fetchImpl,
      now: new Date('2026-12-22T17:00:00.000Z'),
    })
    expect(result).toEqual({ ok: true, triggeredAt: '2026-12-22T17:00:00.000Z' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('returns a clean error when the webhook is non-2xx or unreachable', async () => {
    const failing = jest.fn(async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    await expect(triggerCsBetaIngestWebhook({
      url: 'https://example.test/ingest',
      secret: 'webhook-secret',
      requestedBy: 'admin@openline.us',
      fetchImpl: failing,
    })).resolves.toEqual({ ok: false, error: 'Maximus ingest webhook returned HTTP 500.' })

    const unreachable = jest.fn(async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    await expect(triggerCsBetaIngestWebhook({
      url: 'https://example.test/ingest',
      secret: 'webhook-secret',
      requestedBy: 'admin@openline.us',
      fetchImpl: unreachable,
    })).resolves.toEqual({ ok: false, error: 'Could not reach the Maximus ingest webhook.' })
  })

  it('blocks overlapping and rapid repeat ingest requests', () => {
    expect(tryBeginCsBetaIngest(1_000)).toEqual({ ok: true })
    expect(tryBeginCsBetaIngest(1_100)).toEqual({
      ok: false,
      status: 409,
      error: 'An ingest request is already in progress.',
    })
    finishCsBetaIngest(true, 1_200)
    const blocked = tryBeginCsBetaIngest(1_200 + 1_000)
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.status).toBe(429)
    expect(tryBeginCsBetaIngest(1_200 + CS_BETA_INGEST_COOLDOWN_MS)).toEqual({ ok: true })
  })
})

describe('cs beta rewrite request', () => {
  it('requires both rewrite webhook env vars', () => {
    expect(readCsBetaRewriteWebhookConfig({}).ok).toBe(false)
    expect(readCsBetaRewriteWebhookConfig({
      MAXIMUS_CS_BETA_REWRITE_WEBHOOK_URL: 'https://example.test/rewrite',
    }).ok).toBe(false)
    expect(readCsBetaRewriteWebhookConfig({
      MAXIMUS_CS_BETA_REWRITE_WEBHOOK_SECRET: 'secret',
    }).ok).toBe(false)
    expect(readCsBetaRewriteWebhookConfig({
      MAXIMUS_CS_BETA_REWRITE_WEBHOOK_URL: 'https://example.test/rewrite',
      MAXIMUS_CS_BETA_REWRITE_WEBHOOK_SECRET: 'secret',
    })).toEqual({
      ok: true,
      url: 'https://example.test/rewrite',
      secret: 'secret',
    })
  })

  it('builds the rewrite payload and signs it Stripe-style', () => {
    const requestedAt = new Date('2026-12-24T11:00:00.000Z')
    const body = buildCsBetaRewriteBody({
      threadId: 'thr_123',
      instructions: 'Make it shorter and offer a $25 partial refund.',
      currentProposedResponse: 'Hi, we can help with your return.',
      requestedBy: 'admin@openline.us',
      requestedAt,
    })
    expect(JSON.parse(body)).toEqual({
      event: 'cs_beta.rewrite_requested',
      threadId: 'thr_123',
      instructions: 'Make it shorter and offer a $25 partial refund.',
      currentProposedResponse: 'Hi, we can help with your return.',
      requestedBy: 'admin@openline.us',
      requestedAt: '2026-12-24T11:00:00.000Z',
    })

    const header = signCsBetaRewriteBody('webhook-secret', body, requestedAt.getTime())
    const t = Math.floor(requestedAt.getTime() / 1000)
    const v1 = createHmac('sha256', 'webhook-secret').update(`${t}.${body}`).digest('hex')
    expect(header).toBe(`t=${t},v1=${v1}`)
  })

  it('posts a signed rewrite webhook and treats 2xx as success', async () => {
    const fetchImpl = jest.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('POST')
      expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
      const signature = (init?.headers as Record<string, string>)['X-Openline-Signature']
      expect(signature).toMatch(/^t=\d+,v1=[0-9a-f]+$/)
      const payload = JSON.parse(String(init?.body))
      expect(payload.event).toBe('cs_beta.rewrite_requested')
      expect(payload.threadId).toBe('thr_123')
      expect(payload.instructions).toBe('Explain the 90-day return window politely.')
      return new Response('{}', { status: 202 })
    }) as unknown as typeof fetch

    const result = await triggerCsBetaRewriteWebhook({
      url: 'https://example.test/rewrite',
      secret: 'webhook-secret',
      threadId: 'thr_123',
      instructions: 'Explain the 90-day return window politely.',
      currentProposedResponse: 'Hi there.',
      requestedBy: 'cs@openline.us',
      fetchImpl,
      now: new Date('2026-12-24T11:00:00.000Z'),
    })
    expect(result).toEqual({ ok: true, requestedAt: '2026-12-24T11:00:00.000Z' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('returns a clean error when the rewrite webhook is non-2xx or unreachable', async () => {
    const failing = jest.fn(async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    await expect(triggerCsBetaRewriteWebhook({
      url: 'https://example.test/rewrite',
      secret: 'webhook-secret',
      threadId: 'thr_123',
      instructions: 'Make it shorter',
      currentProposedResponse: 'Hi there.',
      requestedBy: 'admin@openline.us',
      fetchImpl: failing,
    })).resolves.toEqual({ ok: false, error: 'Maximus rewrite webhook returned HTTP 500.' })

    const unreachable = jest.fn(async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    await expect(triggerCsBetaRewriteWebhook({
      url: 'https://example.test/rewrite',
      secret: 'webhook-secret',
      threadId: 'thr_123',
      instructions: 'Make it shorter',
      currentProposedResponse: 'Hi there.',
      requestedBy: 'admin@openline.us',
      fetchImpl: unreachable,
    })).resolves.toEqual({ ok: false, error: 'Could not reach the Maximus rewrite webhook.' })
  })

  it('treats a rewrite as pending only while the request is fresh', () => {
    const requestedAt = new Date('2026-12-24T11:00:00.000Z')
    expect(isCsBetaRewritePending({ rewriteStatus: 'PENDING', rewriteRequestedAt: requestedAt }, requestedAt.getTime() + 1_000)).toBe(true)
    expect(isCsBetaRewritePending({ rewriteStatus: 'FAILED', rewriteRequestedAt: requestedAt }, requestedAt.getTime() + 1_000)).toBe(false)
    expect(isCsBetaRewritePending({
      rewriteStatus: 'PENDING',
      rewriteRequestedAt: requestedAt,
    }, requestedAt.getTime() + CS_BETA_REWRITE_STALE_MS)).toBe(false)
  })
})

describe('cs beta proposed-response language', () => {
  it('detects Spanish proposed responses and leaves English drafts alone', () => {
    expect(detectCsBetaLanguage('Hola, vemos que su pedido se envió por UPS y la devolución ya está autorizada.').name).toBe('Spanish')
    expect(detectCsBetaLanguage('Hi, we see your order shipped UPS and a return is authorized.').isEnglish).toBe(true)
    expect(isEnglishLanguageLabel('en')).toBe(true)
    expect(isEnglishLanguageLabel('Spanish')).toBe(false)
    expect(languageDisplayName('es')).toBe('Spanish')
    expect(resolveCsBetaResponseLanguage({ proposedResponseLanguage: 'es' }).name).toBe('Spanish')
  })

  it('offers an English preview for saved translations, labeled languages, or detected non-English text', () => {
    expect(shouldOfferCsBetaEnglishTranslate({
      proposedResponse: 'Hola, su pedido ya fue enviado.',
    })).toBe(true)
    expect(shouldOfferCsBetaEnglishTranslate({
      proposedResponse: 'Hi, your order has shipped.',
      proposedResponseLanguage: 'Spanish',
    })).toBe(true)
    expect(shouldOfferCsBetaEnglishTranslate({
      proposedResponse: 'Hola, su pedido ya fue enviado.',
      proposedResponseEnglish: 'Hi, your order has shipped.',
    })).toBe(true)
    expect(shouldOfferCsBetaEnglishTranslate({
      proposedResponse: 'Hi, your order has shipped.',
      proposedResponseLanguage: 'English',
    })).toBe(false)
    expect(englishViewCaption('Spanish')).toBe('English view — message will still send in Spanish')
  })
})
