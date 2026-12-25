/**
 * Amazon no-response-needed URL extraction, list serialization, status
 * counts, and the MAXIMUS mark-as-no-response-needed endpoint.
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  extractAmazonNoResponseNeededUrl,
  latestAmazonNoResponseNeededUrl,
  validateAmazonNoResponseNeededUrl,
} from '../lib/cs-beta/no-response-needed'
import { serializeThreadListItem } from '../lib/cs-beta/serialize'

const SAMPLE_URL =
  'https://sellercentral.amazon.com/messaging/no-response-needed?t=A08812822II772KLSVKDA&m=A04619293UOIV03DKDM69&mp=ATVPDKIKX0DER&c=A3CUWXS22IILW1&h=7b72e646cd2415184149c33df6bb43ecbccc3131&s=1'

const SAMPLE_EMAIL = [
  'You have received a message from an Amazon customer.',
  '',
  '------------- Begin message -------------',
  'Thanks, that answers my question.',
  '------------- End message -------------',
  '',
  `Resolve Case ${SAMPLE_URL}`,
].join('\n')

const mockPrisma = {
  csBetaThread: { findUnique: jest.fn(), findMany: jest.fn(), groupBy: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  csBetaMessage: { findUnique: jest.fn(), create: jest.fn() },
  csBetaFeedback: { findMany: jest.fn() },
  csBetaDraft: { findMany: jest.fn() },
  user: { findMany: jest.fn() },
  order: { findMany: jest.fn() },
  mFNReturn: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/cs-beta/admin', () => ({
  requireCsBetaAdmin: jest.fn(),
  isAuthUser: (value: unknown) => !(value instanceof NextResponse) && !!value && typeof value === 'object' && 'dbId' in (value as object),
}))
jest.mock('@/lib/cs-beta/mailbox', () => ({ getCsBetaMailboxStatus: jest.fn() }))
jest.mock('@/lib/cs-beta/thread-detail', () => ({ loadCsBetaThreadDetail: jest.fn() }))
jest.mock('@/lib/cs-beta/attachments', () => ({ storeCsBetaAttachments: jest.fn() }))
jest.mock('@/lib/cs-beta/holdover-send', () => ({ maybeSendCsBetaHoldover: jest.fn() }))
jest.mock('@/lib/maximus-auth', () => ({ checkMaximusCsBetaAuth: jest.fn() }))

import { requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'
import { storeCsBetaAttachments } from '@/lib/cs-beta/attachments'
import { maybeSendCsBetaHoldover } from '@/lib/cs-beta/holdover-send'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { GET as listThreads } from '@/app/api/cs-beta/route'
import { POST as markNoResponseNeeded } from '@/app/api/cs-beta/[id]/no-response-needed/route'
import { POST as ingestBuyerMessage } from '@/app/api/maximus/cs-beta/ingest/route'

const requireAdminMock = requireCsBetaAdmin as jest.MockedFunction<typeof requireCsBetaAdmin>
const mailboxMock = getCsBetaMailboxStatus as jest.MockedFunction<typeof getCsBetaMailboxStatus>
const detailMock = loadCsBetaThreadDetail as jest.MockedFunction<typeof loadCsBetaThreadDetail>
const storeAttachmentsMock = storeCsBetaAttachments as jest.MockedFunction<typeof storeCsBetaAttachments>
const holdoverMock = maybeSendCsBetaHoldover as jest.MockedFunction<typeof maybeSendCsBetaHoldover>
const maximusAuthMock = checkMaximusCsBetaAuth as jest.MockedFunction<typeof checkMaximusCsBetaAuth>

const THREAD_ID = 'thread-nrn-1'

describe('extractAmazonNoResponseNeededUrl', () => {
  it('parses the plain-text Amazon Resolve Case line', () => {
    expect(extractAmazonNoResponseNeededUrl(SAMPLE_EMAIL)).toBe(SAMPLE_URL)
  })

  it('decodes HTML &amp; entities in the query string', () => {
    const html = `Resolve Case https://sellercentral.amazon.com/messaging/no-response-needed?t=A08812822II772KLSVKDA&amp;m=A04619293UOIV03DKDM69&amp;mp=ATVPDKIKX0DER&amp;c=A3CUWXS22IILW1&amp;h=7b72e646cd2415184149c33df6bb43ecbccc3131&amp;s=1`
    expect(extractAmazonNoResponseNeededUrl(html)).toBe(SAMPLE_URL)
  })

  it('strips trailing punctuation', () => {
    expect(extractAmazonNoResponseNeededUrl(`Resolve Case ${SAMPLE_URL}.`)).toBe(SAMPLE_URL)
    expect(extractAmazonNoResponseNeededUrl(`(${SAMPLE_URL})`)).toBe(SAMPLE_URL)
  })

  it('rejects spoofed hosts and paths', () => {
    expect(extractAmazonNoResponseNeededUrl(
      'https://sellercentral.amazon.com.evil.example/messaging/no-response-needed?t=1',
    )).toBeNull()
    expect(extractAmazonNoResponseNeededUrl(
      'https://evil.example/messaging/no-response-needed?t=1',
    )).toBeNull()
    expect(extractAmazonNoResponseNeededUrl(
      'https://sellercentral.amazon.com/messaging/other?t=1',
    )).toBeNull()
    expect(extractAmazonNoResponseNeededUrl(
      'http://sellercentral.amazon.com/messaging/no-response-needed?t=1',
    )).toBeNull()
    expect(validateAmazonNoResponseNeededUrl(
      'https://sellercentral.amazon.com/messaging/no-response-needed/extra?t=1',
    )).toBeNull()
    expect(validateAmazonNoResponseNeededUrl(
      'https://www.sellercentral.amazon.com/messaging/no-response-needed?t=1',
    )).toBeNull()
  })

  it('picks the latest inbound message URL', () => {
    const older = 'https://sellercentral.amazon.com/messaging/no-response-needed?t=OLDER&m=1'
    const newer = 'https://sellercentral.amazon.com/messaging/no-response-needed?t=NEWER&m=2'
    expect(latestAmazonNoResponseNeededUrl([
      { direction: 'OUTBOUND', bodyText: newer, receivedAt: '2026-12-25T12:00:00.000Z' },
      { direction: 'INBOUND', bodyText: `Resolve Case ${older}`, receivedAt: '2026-12-24T12:00:00.000Z' },
      { direction: 'INBOUND', bodyText: `Resolve Case ${newer}`, receivedAt: '2026-12-25T11:00:00.000Z' },
    ])).toBe(newer)
  })

  it('returns null when no inbound message has a valid URL', () => {
    expect(latestAmazonNoResponseNeededUrl([
      { direction: 'INBOUND', bodyText: 'Thanks!', receivedAt: '2026-12-25T11:00:00.000Z' },
    ])).toBeNull()
  })
})

describe('serializeThreadListItem no-response-needed URL', () => {
  const base = {
    id: THREAD_ID,
    amazonOrderId: '111-1234567-1234567',
    buyerAlias: 'buyer@marketplace.amazon.com',
    buyerName: 'Buyer',
    subject: 'Question',
    status: 'NEEDS_REVIEW',
    summary: 'Buyer said thanks',
    confidence: 80,
    isSample: false,
    lastMessageAt: new Date('2026-12-25T11:00:00.000Z'),
  }

  it('exposes amazonNoResponseNeededUrl from inbound messages newest first', () => {
    const older = 'https://sellercentral.amazon.com/messaging/no-response-needed?t=OLDER'
    const row = serializeThreadListItem({
      ...base,
      messages: [
        { bodyText: 'Latest inbound without a resolve link', receivedAt: new Date('2026-12-25T11:00:00.000Z') },
        { bodyText: `Resolve Case ${older}`, receivedAt: new Date('2026-12-24T11:00:00.000Z') },
      ],
    })
    expect(row.amazonNoResponseNeededUrl).toBe(older)
    expect(row.status).toBe('NEEDS_REVIEW')
  })

  it('keeps NO_RESPONSE_NEEDED on the serialized list row', () => {
    const row = serializeThreadListItem({
      ...base,
      status: 'NO_RESPONSE_NEEDED',
      messages: [{ bodyText: SAMPLE_EMAIL, receivedAt: new Date('2026-12-25T11:00:00.000Z') }],
    })
    expect(row.status).toBe('NO_RESPONSE_NEEDED')
    expect(row.amazonNoResponseNeededUrl).toBe(SAMPLE_URL)
  })
})

describe('GET /api/cs-beta NO_RESPONSE_NEEDED counts', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    requireAdminMock.mockResolvedValue({ dbId: 'user-1', role: 'ADMIN' } as never)
    mailboxMock.mockResolvedValue({ mailbox: 'maximus@openline.us', connected: false, reason: 'Mailbox not connected' })
    mockPrisma.csBetaThread.findMany.mockResolvedValue([])
    mockPrisma.csBetaFeedback.findMany.mockResolvedValue([])
    mockPrisma.csBetaDraft.findMany.mockResolvedValue([])
    mockPrisma.order.findMany.mockResolvedValue([])
    mockPrisma.mFNReturn.findMany.mockResolvedValue([])
    mockPrisma.$queryRaw.mockResolvedValue([])
  })

  it('counts NO_RESPONSE_NEEDED separately from NEEDS_REVIEW and includes it in ALL', async () => {
    mockPrisma.csBetaThread.groupBy.mockResolvedValue([
      { status: 'NEEDS_REVIEW', _count: { _all: 2 } },
      { status: 'NO_RESPONSE_NEEDED', _count: { _all: 3 } },
      { status: 'SENT', _count: { _all: 1 } },
    ])
    const res = await listThreads(new NextRequest('http://localhost/api/cs-beta?status=NO_RESPONSE_NEEDED'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mockPrisma.csBetaThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'NO_RESPONSE_NEEDED' },
    }))
    expect(body.counts).toEqual(expect.objectContaining({
      ALL: 6,
      NEEDS_REVIEW: 2,
      NO_RESPONSE_NEEDED: 3,
      SENT: 1,
    }))
  })
})

describe('POST /api/cs-beta/[id]/no-response-needed', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    requireAdminMock.mockResolvedValue({
      dbId: 'user-1',
      role: 'ADMIN',
      email: 'admin@openline.us',
      name: 'Admin',
    } as never)
    mockPrisma.csBetaThread.findUnique.mockResolvedValue({
      id: THREAD_ID,
      status: 'NEEDS_REVIEW',
      rewriteStatus: 'PENDING',
    })
    mockPrisma.csBetaThread.update.mockResolvedValue({ id: THREAD_ID, status: 'NO_RESPONSE_NEEDED' })
    detailMock.mockResolvedValue({
      thread: {
        id: THREAD_ID,
        status: 'NO_RESPONSE_NEEDED',
        amazonNoResponseNeededUrl: SAMPLE_URL,
      },
    } as never)
  })

  it('marks the thread, clears rewrite fields, and returns the Amazon URL', async () => {
    const res = await markNoResponseNeeded(
      new NextRequest(`http://localhost/api/cs-beta/${THREAD_ID}/no-response-needed`, { method: 'POST' }),
      { params: { id: THREAD_ID } },
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(mockPrisma.csBetaThread.update).toHaveBeenCalledWith({
      where: { id: THREAD_ID },
      data: {
        status: 'NO_RESPONSE_NEEDED',
        rewriteStatus: null,
        rewriteInstructions: null,
        rewriteRequestedAt: null,
        rewriteRequestedBy: null,
        rewriteError: null,
      },
    })
    expect(body.ok).toBe(true)
    expect(body.amazonNoResponseNeededUrl).toBe(SAMPLE_URL)
    expect(body.thread.status).toBe('NO_RESPONSE_NEEDED')
  })

  it('returns 404 when the thread is missing', async () => {
    mockPrisma.csBetaThread.findUnique.mockResolvedValue(null)
    const res = await markNoResponseNeeded(
      new NextRequest(`http://localhost/api/cs-beta/${THREAD_ID}/no-response-needed`, { method: 'POST' }),
      { params: { id: THREAD_ID } },
    )
    expect(res.status).toBe(404)
    expect(mockPrisma.csBetaThread.update).not.toHaveBeenCalled()
  })
})

describe('POST /api/maximus/cs-beta/ingest reopens NO_RESPONSE_NEEDED', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    maximusAuthMock.mockReturnValue(null)
    mockPrisma.csBetaMessage.findUnique.mockResolvedValue(null)
    storeAttachmentsMock.mockResolvedValue([])
    holdoverMock.mockResolvedValue({ sent: false } as never)
    mockPrisma.user.findMany.mockResolvedValue([])
    mockPrisma.csBetaThread.upsert.mockResolvedValue({
      id: THREAD_ID,
      isSample: false,
      buyerName: 'Buyer',
      replyToAddress: 'buyer@marketplace.amazon.com',
      subject: 'Thanks',
      gmailThreadId: 'gthread-1',
    })
    mockPrisma.csBetaMessage.create.mockResolvedValue({ id: 'msg-2' })
  })

  it('sets NEEDS_REVIEW when a buyer replies, including after NO_RESPONSE_NEEDED', async () => {
    const res = await ingestBuyerMessage(new NextRequest('http://localhost/api/maximus/cs-beta/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
      body: JSON.stringify({
        gmailMessageId: 'gmail-2',
        sender: 'Buyer <buyer@marketplace.amazon.com>',
        buyerAlias: 'buyer@marketplace.amazon.com',
        replyTo: 'buyer@marketplace.amazon.com',
        subject: 'Follow up',
        bodyText: 'One more question about the order.',
        receivedAt: '2026-12-25T15:00:00.000Z',
        amazonOrderId: '111-1234567-1234567',
      }),
    }))
    expect(res.status).toBe(200)
    expect(mockPrisma.csBetaThread.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({ status: 'NEEDS_REVIEW' }),
    }))
  })
})
