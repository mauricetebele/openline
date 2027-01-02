/**
 * Route-level checks for approving a Renewed ASIN case message and sending it.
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

import { GET as noriGET } from '@/app/api/nori/renewed-asin-requests/[id]/route'
import { POST as submitPOST } from '@/app/api/renewed-asin-requests/[id]/submit/route'
import { PATCH as draftPATCH } from '@/app/api/renewed-asin-requests/[id]/case-message/route'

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

const APPROVED = 'Hello Amazon Renewed team,\n\nPlease create this listing.'

function submitPost(body: unknown, id = 'req_1') {
  return submitPOST(
    new NextRequest(`http://localhost/api/renewed-asin-requests/${id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: { id } },
  )
}

function draftPatch(body: unknown, id = 'req_1') {
  return draftPATCH(
    new NextRequest(`http://localhost/api/renewed-asin-requests/${id}/case-message`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: { id } },
  )
}

function noriGet(id = 'req_1') {
  return noriGET(
    new NextRequest(`http://localhost/api/nori/renewed-asin-requests/${id}`, {
      headers: { Authorization: `Bearer ${RESULT_KEY}` },
    }),
    { params: { id } },
  )
}

const baseRequest = {
  id: 'req_1',
  status: 'ready',
  referenceAsin: 'B08N5WRWNW',
  referenceTitle: 'Title',
  differences: [],
  notes: null,
  newTitle: 'New title',
  proposedTitle: null,
  assignedUpc: '036000291452',
  newAsin: null,
  amazonCaseId: null,
  imagesFromAsin: null,
  internalSku: null,
  caseMessageDraft: null,
  caseMessageApproved: null,
  caseMessageApprovedAt: null,
  caseMessageApprovedBy: null,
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
  mockPrisma.renewedAsinRequest.findUniqueOrThrow.mockResolvedValue({
    ...baseRequest,
    status: 'sending_to_amazon',
    caseMessageDraft: APPROVED,
    caseMessageApproved: APPROVED,
    caseMessageApprovedBy: 'Admin',
  })
  mockPrisma.renewedAsinRequest.update.mockResolvedValue(baseRequest)
  mockPrisma.renewedAsinRequestEvent.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'evt_created',
    createdAt: new Date(),
    ...data,
  }))
  mockPrisma.noriRequest.findFirst.mockResolvedValue(null)
  getAuthUser.mockResolvedValue(ADMIN)
})

afterAll(() => {
  process.env = { ...originalEnv }
})

describe('PATCH /api/renewed-asin-requests/[id]/case-message', () => {
  it('saves the edited draft on the request', async () => {
    mockPrisma.renewedAsinRequest.findUniqueOrThrow.mockResolvedValue({
      ...baseRequest,
      caseMessageDraft: 'Edited draft',
    })
    const res = await draftPatch({ caseMessageDraft: '  Edited draft  ' })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequest.update).toHaveBeenCalledWith({
      where: { id: 'req_1' },
      data: expect.objectContaining({ caseMessageDraft: 'Edited draft' }),
    })
  })

  it('rejects draft edits after approval', async () => {
    mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue({
      ...baseRequest,
      caseMessageApproved: APPROVED,
      status: 'sending_to_amazon',
    })
    const res = await draftPatch({ caseMessageDraft: 'Nope' })
    expect(res.status).toBe(409)
    expect(mockPrisma.renewedAsinRequest.update).not.toHaveBeenCalled()
  })
})

describe('POST /api/renewed-asin-requests/[id]/submit', () => {
  it('saves the approved text, marks sending_to_amazon, and dispatches approvedMessage', async () => {
    dispatchRenewedAsinNoriJob.mockResolvedValue({
      ok: true,
      httpStatus: 200,
      request: { id: 'nori_1', action: 'renewed_asin_submit', status: 'pending' },
    })
    mockPrisma.renewedAsinRequest.findUnique
      .mockResolvedValueOnce(baseRequest)
      .mockResolvedValueOnce(baseRequest)
      .mockResolvedValue({
        ...baseRequest,
        status: 'sending_to_amazon',
        caseMessageApproved: APPROVED,
      })

    const res = await submitPost({ approvedMessage: `  ${APPROVED}  ` })
    expect(res.status).toBe(200)
    expect(mockPrisma.renewedAsinRequest.update).toHaveBeenCalledWith({
      where: { id: 'req_1' },
      data: expect.objectContaining({
        caseMessageApproved: APPROVED,
        caseMessageApprovedBy: 'Admin',
        status: 'sending_to_amazon',
      }),
    })
    expect(dispatchRenewedAsinNoriJob).toHaveBeenCalledWith(
      'renewed_asin_submit',
      'req_1',
      'Admin',
      'user-admin',
      { approvedMessage: APPROVED },
    )
  })

  it('refuses a second submit when amazonCaseId already exists', async () => {
    mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue({
      ...baseRequest,
      amazonCaseId: '1234567890',
      status: 'submitted_to_amazon',
    })
    const res = await submitPost({ approvedMessage: APPROVED })
    expect(res.status).toBe(409)
    expect(dispatchRenewedAsinNoriJob).not.toHaveBeenCalled()
  })

  it('refuses a second submit while a submit job is pending', async () => {
    mockPrisma.noriRequest.findFirst.mockResolvedValue({
      id: 'nori_pending',
      action: 'renewed_asin_submit',
      status: 'pending',
    })
    const res = await submitPost({ approvedMessage: APPROVED })
    expect(res.status).toBe(409)
    expect(dispatchRenewedAsinNoriJob).not.toHaveBeenCalled()
  })

  it('rejects a blank approved message', async () => {
    const res = await submitPost({ approvedMessage: '   ' })
    expect(res.status).toBe(400)
    expect(dispatchRenewedAsinNoriJob).not.toHaveBeenCalled()
  })
})

describe('GET /api/nori/renewed-asin-requests/[id]', () => {
  it('returns caseMessageApproved for Nori', async () => {
    mockPrisma.renewedAsinRequest.findUnique.mockResolvedValue({
      ...baseRequest,
      caseMessageApproved: APPROVED,
      status: 'sending_to_amazon',
    })
    const res = await noriGet()
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.request.caseMessageApproved).toBe(APPROVED)
    expect(data.request.caseMessageTemplate).toContain('Hello Amazon Renewed team,')
  })
})
