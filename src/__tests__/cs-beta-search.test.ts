/**
 * CS Beta inbox search: client matching, Prisma where construction, and the
 * list API `q` param. Prisma and auth are mocked so these stay unit tests.
 */
import { NextRequest, NextResponse } from 'next/server'
import {
  csBetaThreadTextSearchOr,
  formatAmazonOrderIdFromDigits,
  looksLikeOrderNumberQuery,
  mergeCsBetaThreadSearchWhere,
  normalizeCsBetaSearchQuery,
  resolveCsBetaThreadSearchWhere,
  threadMatchesCsBetaSearch,
} from '../lib/cs-beta/search'

const mockPrisma = {
  csBetaThread: { findMany: jest.fn(), groupBy: jest.fn() },
  csBetaFeedback: { findMany: jest.fn() },
  csBetaDraft: { findMany: jest.fn() },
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

import { requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import { GET } from '@/app/api/cs-beta/route'

const requireAdminMock = requireCsBetaAdmin as jest.MockedFunction<typeof requireCsBetaAdmin>
const mailboxMock = getCsBetaMailboxStatus as jest.MockedFunction<typeof getCsBetaMailboxStatus>

const SAMPLE_THREAD = {
  amazonOrderId: '111-0000001-0000001',
  buyerAlias: 'sample-buyer-a@marketplace.amazon.com',
  buyerName: 'Sample Buyer A',
  subject: 'SAMPLE: Question about order 111-0000001-0000001',
  summary: 'SAMPLE inquiry: buyer reports a scratch and asks whether a return is already open.',
  replyToAddress: 'sample-buyer-a@marketplace.amazon.com',
}

describe('cs beta search matching', () => {
  it('normalizes and caps the query', () => {
    expect(normalizeCsBetaSearchQuery('  Buyer A  ')).toBe('Buyer A')
    expect(normalizeCsBetaSearchQuery('x'.repeat(250)).length).toBe(200)
  })

  it('matches buyer name, alias, subject, and summary case-insensitively', () => {
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, 'buyer a')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, 'SAMPLE-BUYER-A')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, 'scratch')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, 'cancel')).toBe(false)
  })

  it('matches Amazon order numbers with or without dashes', () => {
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, '111-0000001-0000001')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, '11100000010000001')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, '0000001')).toBe(true)
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, '999-0000001-0000001')).toBe(false)
  })

  it('treats an empty query as a match-all', () => {
    expect(threadMatchesCsBetaSearch(SAMPLE_THREAD, '   ')).toBe(true)
  })

  it('rebuilds a dashed Amazon order id from 17 digits', () => {
    expect(formatAmazonOrderIdFromDigits('11100000010000001')).toBe('111-0000001-0000001')
    expect(formatAmazonOrderIdFromDigits('1110000001')).toBeNull()
    expect(looksLikeOrderNumberQuery('111-0000001')).toBe(true)
    expect(looksLikeOrderNumberQuery('Sample Buyer')).toBe(false)
  })
})

describe('cs beta search where', () => {
  it('builds case-insensitive OR clauses across thread and message text', () => {
    const ors = csBetaThreadTextSearchOr('Scratch')
    expect(ors).toEqual(expect.arrayContaining([
      { buyerName: { contains: 'Scratch', mode: 'insensitive' } },
      { buyerAlias: { contains: 'Scratch', mode: 'insensitive' } },
      { amazonOrderId: { contains: 'Scratch', mode: 'insensitive' } },
      { subject: { contains: 'Scratch', mode: 'insensitive' } },
      { summary: { contains: 'Scratch', mode: 'insensitive' } },
      { replyToAddress: { contains: 'Scratch', mode: 'insensitive' } },
    ]))
    expect(ors.some(clause => 'messages' in clause)).toBe(true)
  })

  it('adds a dashed order-id clause when the query is 17 digits', () => {
    const ors = csBetaThreadTextSearchOr('11100000010000001')
    expect(ors).toEqual(expect.arrayContaining([
      { amazonOrderId: { contains: '111-0000001-0000001', mode: 'insensitive' } },
    ]))
  })

  it('keeps the status filter when merging search clauses', () => {
    const merged = mergeCsBetaThreadSearchWhere(
      { status: 'NEEDS_REVIEW' },
      csBetaThreadTextSearchOr('Buyer A'),
    )
    expect(merged).toEqual({
      AND: [
        { status: 'NEEDS_REVIEW' },
        { OR: csBetaThreadTextSearchOr('Buyer A') },
      ],
    })
  })

  it('returns the status filter unchanged when the query is empty', async () => {
    await expect(resolveCsBetaThreadSearchWhere(mockPrisma as never, '  ', { status: 'SENT' }))
      .resolves.toEqual({ status: 'SENT' })
    expect(mockPrisma.order.findMany).not.toHaveBeenCalled()
  })

  it('includes tracking and dash-stripped order matches from related lookups', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([{ id: 'thr-dashless' }])
    mockPrisma.order.findMany.mockResolvedValue([{ amazonOrderId: '111-0000001-0000001' }])
    mockPrisma.mFNReturn.findMany.mockResolvedValue([{ orderId: '111-0000002-0000002' }])

    const where = await resolveCsBetaThreadSearchWhere(mockPrisma as never, '1110000001', {})
    expect(where).toEqual({
      OR: expect.arrayContaining([
        { id: { in: ['thr-dashless'] } },
        { amazonOrderId: { in: ['111-0000001-0000001', '111-0000002-0000002'] } },
      ]),
    })
    expect(mockPrisma.$queryRaw).toHaveBeenCalled()
    expect(mockPrisma.order.findMany).toHaveBeenCalled()
  })
})

describe('GET /api/cs-beta search', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    requireAdminMock.mockResolvedValue({ dbId: 'user-1', role: 'ADMIN' } as never)
    mailboxMock.mockResolvedValue({ mailbox: 'maximus@openline.us', connected: false, reason: 'Mailbox not connected' })
    mockPrisma.csBetaThread.findMany.mockResolvedValue([])
    mockPrisma.csBetaThread.groupBy.mockResolvedValue([])
    mockPrisma.csBetaFeedback.findMany.mockResolvedValue([])
    mockPrisma.csBetaDraft.findMany.mockResolvedValue([])
    mockPrisma.order.findMany.mockResolvedValue([])
    mockPrisma.mFNReturn.findMany.mockResolvedValue([])
    mockPrisma.$queryRaw.mockResolvedValue([])
  })

  it('lists threads without a search clause when q is omitted', async () => {
    const res = await GET(new NextRequest('http://localhost/api/cs-beta?status=NEEDS_REVIEW'))
    expect(res.status).toBe(200)
    expect(mockPrisma.csBetaThread.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'NEEDS_REVIEW' },
      take: 500,
    }))
  })

  it('passes a search where clause when q is present', async () => {
    const res = await GET(new NextRequest('http://localhost/api/cs-beta?status=SENT&q=Buyer%20A'))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.query).toBe('Buyer A')
    const where = mockPrisma.csBetaThread.findMany.mock.calls[0][0].where
    expect(where).toEqual({
      AND: [
        { status: 'SENT' },
        { OR: expect.arrayContaining([
          { buyerName: { contains: 'Buyer A', mode: 'insensitive' } },
        ]) },
      ],
    })
  })
})
