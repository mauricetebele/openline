/**
 * Route-level checks for Nori MFN return-label GET/PATCH.
 * Prisma is mocked; NORI_RESULT_KEY auth is real.
 */
import { NextRequest } from 'next/server'

const mockPrisma = {
  mFNReturn: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  returnLabel: {
    findUnique: jest.fn(),
  },
}

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))

import { PNG } from 'pngjs'
import { GET, PATCH } from '@/app/api/nori/mfn-return-labels/[id]/route'
import { JPEG_UNAVAILABLE } from '@/lib/mfn-return-labels'

const RESULT_KEY = 'nori-result-test-key'
const originalEnv = { ...process.env }

const PDF_B64 = Buffer.from('%PDF-1.4 fake label').toString('base64')

function pngBase64() {
  const png = new PNG({ width: 4, height: 6 })
  png.data.fill(200)
  return PNG.sync.write(png).toString('base64')
}

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in originalEnv)) delete process.env[key]
  }
  Object.assign(process.env, originalEnv)
}

function noriGet(id = 'ret_1', key: string | null = RESULT_KEY) {
  return GET(
    new NextRequest(`http://localhost/api/nori/mfn-return-labels/${id}`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    }),
    { params: { id } },
  )
}

function noriPatch(body: unknown, id = 'ret_1') {
  return PATCH(
    new NextRequest(`http://localhost/api/nori/mfn-return-labels/${id}`, {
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

beforeEach(() => {
  jest.clearAllMocks()
  process.env.NORI_RESULT_KEY = RESULT_KEY
})

afterEach(() => { restoreEnv() })

describe('GET /api/nori/mfn-return-labels/:id', () => {
  it('rejects a missing bearer token', async () => {
    const res = await noriGet('ret_1', null)
    expect(res.status).toBe(401)
  })

  it('returns a JPEG built from the stored labelImageData PNG', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1', orderId: '111-0000000-0000000', rmaId: 'RMA1',
      sellerReturnLabelId: 'lbl_1', sellerReturnTracking: '1Z999', sellerReturnCarrier: 'UPS',
    })
    mockPrisma.returnLabel.findUnique.mockResolvedValue({
      id: 'lbl_1', amazonOrderId: '111-0000000-0000000', trackingNumber: '1Z999',
      shipmentId: '1Z999', labelData: PDF_B64, labelImageData: pngBase64(), voided: false,
    })
    const res = await noriGet()
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).toMatchObject({
      ok: true,
      orderId: '111-0000000-0000000',
      returnRequestId: 'RMA1',
      trackingNumber: '1Z999',
      carrier: 'UPS',
      contentType: 'image/jpeg',
    })
    expect(data.fileName).toMatch(/\.jpg$/)
    const bytes = Buffer.from(data.contentBase64, 'base64')
    expect(bytes[0]).toBe(0xff)
    expect(bytes[1]).toBe(0xd8)
  })

  it('errors clearly when the stored label has no PNG/JPEG source', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1', orderId: '111-0000000-0000000', rmaId: 'RMA1',
      sellerReturnLabelId: 'lbl_1', sellerReturnTracking: '1Z999', sellerReturnCarrier: 'UPS',
    })
    mockPrisma.returnLabel.findUnique.mockResolvedValue({
      id: 'lbl_1', amazonOrderId: '111-0000000-0000000', trackingNumber: '1Z999',
      shipmentId: '1Z999', labelData: PDF_B64, labelImageData: null, voided: false,
    })
    const res = await noriGet()
    expect(res.status).toBe(422)
    const data = await res.json()
    expect(data.ok).toBe(false)
    expect(data.error).toBe(JPEG_UNAVAILABLE)
  })
})

describe('PATCH /api/nori/mfn-return-labels/:id', () => {
  it('marks the return uploaded and writes tracking so it leaves Needs Label', async () => {
    mockPrisma.mFNReturn.findUnique.mockResolvedValue({
      id: 'ret_1',
      sellerReturnLabelId: 'lbl_1',
      sellerReturnTracking: '1Z999',
      sellerReturnCarrier: 'UPS',
      trackingNumber: null,
    })
    mockPrisma.mFNReturn.update.mockResolvedValue({
      id: 'ret_1',
      sellerReturnLabelUploadedAt: new Date('2027-01-02T00:00:00.000Z'),
      trackingNumber: '1Z999',
    })
    const res = await noriPatch({ uploadedAt: '2027-01-02T00:00:00.000Z', note: 'Uploaded in Seller Central' })
    expect(res.status).toBe(200)
    expect(mockPrisma.mFNReturn.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'ret_1' },
      data: expect.objectContaining({
        trackingNumber: '1Z999',
        returnCarrier: 'UPS',
        needsLabelArchivedStatus: 'label_uploaded',
      }),
    }))
  })
})
