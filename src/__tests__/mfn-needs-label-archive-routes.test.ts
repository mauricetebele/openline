/**
 * Route-level checks for Needs Label ignore / restore.
 * Prisma and auth are mocked.
 */
import { NextRequest } from 'next/server'

const mockPrisma = {
  mFNReturn: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/get-auth-user', () => ({
  getAuthUser: jest.fn(async () => ({ name: 'Pat Seller', email: 'pat@example.com' })),
}))

import { POST as ignorePost } from '@/app/api/returns/needs-label/[id]/ignore/route'
import { POST as restorePost } from '@/app/api/returns/needs-label/[id]/restore/route'

function ignore(id = 'ret_1') {
  return ignorePost(
    new NextRequest(`http://localhost/api/returns/needs-label/${id}/ignore`, { method: 'POST' }),
    { params: { id } },
  )
}

function restore(id = 'ret_1') {
  return restorePost(
    new NextRequest(`http://localhost/api/returns/needs-label/${id}/restore`, { method: 'POST' }),
    { params: { id } },
  )
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('POST /api/returns/needs-label/:id/ignore', () => {
  it('archives the return as Ignored and records who/when', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1',
      sellerReturnLabelUploadedAt: null,
      needsLabelArchivedStatus: null,
      needsLabelIgnoredAt: null,
      needsLabelIgnoredBy: null,
    })
    mockPrisma.mFNReturn.update.mockResolvedValue({
      id: 'ret_1',
      needsLabelIgnoredAt: new Date('2027-01-02T03:00:00.000Z'),
      needsLabelIgnoredBy: 'Pat Seller',
    })
    const res = await ignore()
    expect(res.status).toBe(200)
    expect(mockPrisma.mFNReturn.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'ret_1' },
      data: expect.objectContaining({
        needsLabelArchivedStatus: 'ignored',
        needsLabelIgnoredBy: 'Pat Seller',
      }),
    }))
  })

  it('refuses to ignore a return whose label is already uploaded', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1',
      sellerReturnLabelUploadedAt: new Date(),
      needsLabelArchivedStatus: 'label_uploaded',
      needsLabelIgnoredAt: null,
      needsLabelIgnoredBy: null,
    })
    const res = await ignore()
    expect(res.status).toBe(409)
    expect(mockPrisma.mFNReturn.update).not.toHaveBeenCalled()
  })
})

describe('POST /api/returns/needs-label/:id/restore', () => {
  it('clears the Ignored tag so the return can reappear on Needs Label', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1',
      sellerReturnLabelUploadedAt: null,
      needsLabelArchivedStatus: 'ignored',
      needsLabelIgnoredAt: new Date(),
    })
    mockPrisma.mFNReturn.update.mockResolvedValue({ id: 'ret_1' })
    const res = await restore()
    expect(res.status).toBe(200)
    expect(mockPrisma.mFNReturn.update).toHaveBeenCalledWith(expect.objectContaining({
      data: {
        needsLabelArchivedStatus: null,
        needsLabelIgnoredAt: null,
        needsLabelIgnoredBy: null,
      },
    }))
  })
})
