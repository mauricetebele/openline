/**
 * Route-level checks for the Renewed ASIN case conversation.
 * Prisma, auth, and Nori dispatch are mocked so these stay unit tests.
 */
import { NextRequest } from 'next/server'

const mockPrisma = {
  renewedAsinRequest: {
    findUnique: jest.fn(),
    update: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  renewedAsinRequestEvent: {
    create: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
  },
  noriRequest: {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    create: jest.fn(),
  },
  $transaction: jest.fn(),
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))

const getAuthUser = jest.fn()
jest.mock('@/lib/get-auth-user', () => ({ getAuthUser: (...args: unknown[]) => getAuthUser(...args) }))

const dispatchRenewedAsinNoriJob = jest.fn()
jest.mock('@/lib/renewed-asin-requests/nori', () => {
  const actual = jest.requireActual('@/lib/renewed-asin-requests/nori')
  return {
    ...actual,
    dispatchRenewedAsinNoriJob: (...args: unknown[]) => dispatchRenewedAsinNoriJob(...args),
  }
})

import { PATCH } from '@/app/api/nori/renewed-asin-requests/[id]/route'
import { POST as replyPOST } from '@/app/api/renewed-asin-requests/[id]/reply/route'
import { encodeAmazonMessageDetail } from '@/lib/renewed-asin-requests/conversation'

const RESULT_KEY = 'nori-result-test-key'
const ADMIN = {
  uid: 'fb-admin',
  dbId: 'user-admin',
  email: 'admin@openline.us',
  name: 'Admin',
  role: 'ADMIN',
  roles: ['ADMIN'],
}

const originalEnv = { ...process.env }

function noriPatch(body: unknown, id = 'req_1') {
  return PATCH(
    new NextRequest(`http://localhost/api/nori/renewed-asin-requests/${id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${RESULT_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
    { params: { id } },
  )
}

function replyPost(body: unknown, id = 'req_1') {
  return replyPOST(
    new NextRequest(`http://localhost/api/renewed-asin-requests/${id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: { id } },
  )
}

const baseRequest = {
  id: 'req_1',
  status: 'awaiting_seller_reply',
  referenceAsin: 'B08N5WRWNW',
  referenceTitle: 'Title',
  differences: [],
  notes: null,
  newTitle: 'New title',
  proposedTitle: null,
  assignedUpc: '036000291452',
  newAsin: null,
  amazonCaseId: '1234567890',
  imagesFromAsin: null,
  internalSku: null,
  extra: null,
  createdById: null,
  createdByLabel: null,
  updatedById: null,
  updatedByLabel: null,
  createdAt: new Date('2027-01-01T00:00:00.000Z'),
  updatedAt: new Date('2027-01-01T00:00:00.000Z'),
  upc: null,
  events: [],
}

beforeEach(() => {
  jest.clearAllMocks()
  process.env.NORI_RESULT_KEY = RESULT_KEY
  mockPrisma.$transaction.mockImplementation(async (fn: (tx: typeof mockPrisma) => unknown) => fn(mockPrisma))
  mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue(baseRequest)
  mockPrisma.renewedAsinRequest.findUniqueOrThrow.mockResolvedValue(baseRequest)
  mockPrisma.renewedAsinRequest.update.mockResolvedValue(baseRequest)
  mockPrisma.renewedAsinRequestEvent.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'evt_created',
    createdAt: new Date(),
    ...data,
  }))
  mockPrisma.renewedAsinRequestEvent.findMany.mockResolvedValue([])
  mockPrisma.noriRequest.findFirst.mockResolvedValue(null)
  getAuthUser.mockResolvedValue(ADMIN)
})

afterAll(() => {
  process.env = { ...originalEnv }
})

describe('Nori PATCH amazonMessage / sellerReplySent', () => {
  it('stores an amazon_message event and keeps line breaks', async () => {
    const body = 'Please confirm\nthe UPC.'
    const res = await noriPatch({
      amazonMessage: { body, receivedAt: '2027-01-02T01:17:00.000Z' },
    })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequestEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        requestId: 'req_1',
        action: 'amazon_message',
        actorType: 'nori',
        detail: encodeAmazonMessageDetail(body, '2027-01-02T01:17:00.000Z'),
      }),
    })
  })

  it('rejects an amazonMessage body over 20000 characters', async () => {
    const res = await noriPatch({ amazonMessage: { body: 'x'.repeat(20001) } })
    expect(res.status).toBe(400)
    expect(mockPrisma.renewedAsinRequestEvent.create).not.toHaveBeenCalled()
  })

  it('records seller_reply_sent when eventId matches a requested reply', async () => {
    mockPrisma.renewedAsinRequestEvent.findFirst.mockResolvedValue({
      id: 'evt_reply_1',
      requestId: 'req_1',
      action: 'seller_reply_requested',
    })
    const res = await noriPatch({
      sellerReplySent: { eventId: 'evt_reply_1', sentAt: '2027-01-02T02:00:00.000Z' },
      status: 'submitted_to_amazon',
    })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequestEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'seller_reply_sent',
        detail: JSON.stringify({ eventId: 'evt_reply_1', sentAt: '2027-01-02T02:00:00.000Z' }),
      }),
    })
    expect(mockPrisma.renewedAsinRequest.update).toHaveBeenCalledWith({
      where: { id: 'req_1' },
      data: expect.objectContaining({ status: 'submitted_to_amazon' }),
    })
  })

  it('rejects sellerReplySent when the event is not on this request', async () => {
    mockPrisma.renewedAsinRequestEvent.findFirst.mockResolvedValue(null)
    const res = await noriPatch({ sellerReplySent: { eventId: 'missing' } })
    expect(res.status).toBe(400)
  })

  it('moves sending_to_amazon to submitted_to_amazon when Nori posts a case ID', async () => {
    mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue({
      ...baseRequest,
      status: 'sending_to_amazon',
      amazonCaseId: null,
    })
    mockPrisma.renewedAsinRequest.findUniqueOrThrow.mockResolvedValue({
      ...baseRequest,
      status: 'submitted_to_amazon',
      amazonCaseId: '1234567890',
    })
    const res = await noriPatch({ amazonCaseId: '1234567890' })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequest.update).toHaveBeenCalledWith({
      where: { id: 'req_1' },
      data: expect.objectContaining({
        amazonCaseId: '1234567890',
        status: 'submitted_to_amazon',
      }),
    })
  })
})

describe('POST /api/renewed-asin-requests/[id]/reply', () => {
  it('returns 400 when amazonCaseId is missing', async () => {
    mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue({ ...baseRequest, amazonCaseId: null })
    const res = await replyPost({ message: 'Hello Amazon' })
    expect(res.status).toBe(400)
    expect(dispatchRenewedAsinNoriJob).not.toHaveBeenCalled()
  })

  it('trims the message, records seller_reply_requested, and dispatches renewed_asin_reply', async () => {
    dispatchRenewedAsinNoriJob.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      request: { id: 'nori_1', action: 'renewed_asin_reply', status: 'pending' },
    })
    mockPrisma.renewedAsinRequest.findUnique
      .mockResolvedValueOnce(baseRequest)
      .mockResolvedValueOnce(baseRequest)
      .mockResolvedValue(baseRequest)

    const res = await replyPost({ message: '  Here is the invoice.  ' })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequestEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'seller_reply_requested',
        detail: 'Here is the invoice.',
        actorType: 'user',
        actorLabel: 'Admin',
      }),
    })
    expect(dispatchRenewedAsinNoriJob).toHaveBeenCalledWith(
      'renewed_asin_reply',
      'req_1',
      'Admin',
      'user-admin',
      expect.objectContaining({
        amazonCaseId: '1234567890',
        replyMessage: 'Here is the invoice.',
        replyEventId: 'evt_created',
      }),
    )
  })

  it('rejects a blank reply', async () => {
    const res = await replyPost({ message: '   ' })
    expect(res.status).toBe(400)
    expect(dispatchRenewedAsinNoriJob).not.toHaveBeenCalled()
  })
})
