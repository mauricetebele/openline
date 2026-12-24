/**
 * Failure propagation: cron_runs must show FAILED (never COMPLETED) when work
 * failed or was deferred, killed runs are swept, and a swept run can't flip back.
 */
const mockPrisma = {
  cronRun: { create: jest.fn(), updateMany: jest.fn() },
  orderSyncJob: { updateMany: jest.fn(), findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  amazonAccount: { findMany: jest.fn(), findUniqueOrThrow: jest.fn() },
  backMarketCredential: { findFirst: jest.fn() },
  order: { findMany: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
const mockRunAfn = jest.fn()
jest.mock('@/lib/amazon/afn-report-sync', () => ({ runAfnReportSync: (...a: unknown[]) => mockRunAfn(...a) }))
jest.mock('@/lib/amazon/afn-report-store', () => ({ createPrismaAfnStore: jest.fn(), createSpApiReportsApi: jest.fn() }))
const mockSpGet = jest.fn()
jest.mock('@/lib/amazon/sp-api', () => ({ SpApiClient: jest.fn().mockImplementation(() => ({ get: (...a: unknown[]) => mockSpGet(...a) })) }))
jest.mock('@/lib/push-qty-for-product', () => ({ pushQtyForProducts: jest.fn() }))
jest.mock('@/lib/backmarket/sync-orders', () => ({ syncBackMarketOrders: jest.fn() }))

import { NextRequest } from 'next/server'
import { KILLED_MESSAGE, runCron, sweepStaleCronRuns } from '@/lib/cron-run'
import { GET as fbaGET } from '@/app/api/cron/sync-fba-orders/route'
import { GET as mfnGET } from '@/app/api/cron/sync-orders/route'
import { syncUnshippedOrders } from '@/lib/amazon/sync-orders'

const req = (path: string) => new NextRequest(`http://localhost${path}`, { headers: { authorization: 'Bearer s3cret' } })
const terminalWrites = () => mockPrisma.cronRun.updateMany.mock.calls.map(c => c[0]).filter(a => a.data.status === 'COMPLETED' || (a.data.status === 'FAILED' && a.where.id))

beforeEach(() => {
  jest.clearAllMocks()
  process.env.CRON_SECRET = 's3cret'
  mockPrisma.cronRun.create.mockResolvedValue({ id: 'run1' })
  mockPrisma.cronRun.updateMany.mockResolvedValue({ count: 1 })
  mockPrisma.orderSyncJob.updateMany.mockResolvedValue({ count: 0 })
})

describe('cron-run', () => {
  it('sweeps RUNNING rows older than maxDuration + 60s to FAILED (killed/timed out)', async () => {
    const now = new Date('2026-12-22T20:00:00Z')
    await sweepStaleCronRuns({ name: 'sync-fba-orders', maxDurationSec: 300, now })
    expect(mockPrisma.cronRun.updateMany).toHaveBeenCalledWith({
      where: { status: 'RUNNING', startedAt: { lt: new Date(now.getTime() - 360_000) }, name: 'sync-fba-orders' },
      data: { status: 'FAILED', completedAt: now, error: KILLED_MESSAGE },
    })
  })

  it('every terminal/progress write is conditional on still RUNNING (a swept run cannot flip to COMPLETED)', async () => {
    mockPrisma.cronRun.updateMany.mockResolvedValue({ count: 0 }) // row was swept meanwhile
    await runCron('x', async run => { await run.progress(1, 2); return { ok: true } })
    const calls = mockPrisma.cronRun.updateMany.mock.calls.map(c => c[0]).filter(a => a.where.id === 'run1')
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const c of calls) expect(c.where).toEqual({ id: 'run1', status: 'RUNNING' })
  })

  it('records FAILED with the error when the work throws', async () => {
    await expect(runCron('x', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(terminalWrites()).toEqual([expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED', error: 'boom' }) })])
  })
})

describe('GET /api/cron/sync-fba-orders', () => {
  it('fails the cron run when any stream failed (other streams still ran)', async () => {
    mockRunAfn.mockResolvedValue({
      steps: 3, deadlineReached: false,
      cursors: [{ stream: 'afn-orders', sellerId: 'S', phase: 'IDLE', dataCurrentThrough: '2026-12-22T23:00:00.000Z', rowOffset: 0, totalGroups: null, actions: [] }],
      failures: [{ accountId: 'acct1', stream: 'afn-shipments', error: 'SP-API error (403)' }],
    })
    const res = await fbaGET(req('/api/cron/sync-fba-orders'))
    expect(res.status).toBe(500)
    expect(terminalWrites()).toEqual([expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED', error: expect.stringMatching(/afn-shipments.*403/) }) })])
    // Deadline passed to the engine is well inside the 300s limit.
    const deps = mockRunAfn.mock.calls[0][0]
    expect(deps.deadlineMs - Date.now()).toBeLessThanOrEqual(230_000)
  })

  it('completes when all streams succeed, and retires legacy cron-fba jobs', async () => {
    mockRunAfn.mockResolvedValue({ steps: 1, deadlineReached: false, cursors: [], failures: [] })
    const res = await fbaGET(req('/api/cron/sync-fba-orders'))
    expect(res.status).toBe(200)
    expect(terminalWrites()).toEqual([expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) })])
    expect(mockPrisma.orderSyncJob.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { trigger: 'cron-fba', status: { in: ['PENDING', 'RUNNING'] } } }))
  })
})

describe('MFN sync', () => {
  beforeEach(() => {
    mockPrisma.amazonAccount.findMany.mockResolvedValue([{ id: 'acct1', sellerId: 'SELLER1' }])
    mockPrisma.amazonAccount.findUniqueOrThrow.mockResolvedValue({ id: 'acct1', sellerId: 'SELLER1', marketplaceId: 'M' })
    mockPrisma.orderSyncJob.findFirst.mockResolvedValue(null)
    mockPrisma.orderSyncJob.create.mockResolvedValue({ id: 'job1' })
    mockPrisma.orderSyncJob.update.mockResolvedValue({})
    mockPrisma.backMarketCredential.findFirst.mockResolvedValue(null)
    mockSpGet.mockRejectedValue(new Error('SP-API error (500): upstream'))
  })

  it('syncUnshippedOrders marks the job FAILED and rethrows', async () => {
    await expect(syncUnshippedOrders('acct1', 'job1', 'mfn-only')).rejects.toThrow('upstream')
    expect(mockPrisma.orderSyncJob.update).toHaveBeenLastCalledWith({ where: { id: 'job1' }, data: expect.objectContaining({ status: 'FAILED', errorMessage: expect.stringMatching(/upstream/) }) })
  })

  it('the MFN cron fails its run instead of reporting COMPLETED, and FBA jobs neither block nor get swept by it', async () => {
    const res = await mfnGET(req('/api/cron/sync-orders'))
    expect(res.status).toBe(500)
    expect(terminalWrites()).toEqual([expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })])
    const sweep = mockPrisma.orderSyncJob.updateMany.mock.calls[0][0]
    expect(sweep.where.trigger).toEqual({ not: 'cron-fba' })
    const activeCheck = mockPrisma.orderSyncJob.findFirst.mock.calls.find(c => c[0].where.status)?.[0]
    expect(activeCheck.where.trigger).toEqual({ not: 'cron-fba' })
  })

  it('a deadline-deferred MFN run is FAILED (partial), never COMPLETED', async () => {
    const orders = Array.from({ length: 3 }, (_, i) => ({ AmazonOrderId: `111-${i}`, OrderStatus: 'Unshipped', FulfillmentChannel: 'MFN', PurchaseDate: '2026-12-22T10:00:00Z', LastUpdateDate: '2026-12-22T10:00:00Z' }))
    mockSpGet.mockReset()
    mockSpGet.mockResolvedValueOnce({ payload: { Orders: orders } })
    mockPrisma.order.findMany.mockResolvedValue([])
    // softDeadlineMs = 1ms and the account lookup takes 5ms → the first new order trips the deadline.
    mockPrisma.amazonAccount.findUniqueOrThrow.mockImplementation(() => new Promise(r => setTimeout(() => r({ id: 'acct1', sellerId: 'SELLER1', marketplaceId: 'M' }), 5)))
    await expect(syncUnshippedOrders('acct1', 'job1', 'mfn-only', true, 1)).rejects.toThrow(/Partial sync/)
    expect(mockPrisma.orderSyncJob.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'COMPLETED' }) }))
  })
})
