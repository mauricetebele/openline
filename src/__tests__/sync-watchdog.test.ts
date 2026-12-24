/**
 * Watchdog rules (freshness from the cursor's committed mark, ≥3 failures,
 * suppression) and the cron route's handling of Resend's {error} result.
 */
const mockPrisma = {
  amazonAccount: { findMany: jest.fn() },
  amazonSyncCursor: { findMany: jest.fn() },
  cronRun: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() },
}
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
const mockSend = jest.fn()
jest.mock('@/lib/resend', () => ({ resend: { emails: { send: (...a: unknown[]) => mockSend(...a) } } }))

import { NextRequest } from 'next/server'
import { AFN_SEED, type CursorState } from '@/lib/amazon/afn-report-sync'
import { evaluateSyncHealth, runSyncWatchdog, shouldAlert, type WatchdogDeps } from '@/lib/amazon/afn-sync-watchdog'
import { buildStreamHealth } from '@/lib/amazon/afn-report-sync'
import { GET } from '@/app/api/cron/sync-watchdog/route'

const HOUR = 3_600_000
const NOW = new Date('2026-12-22T18:30:00-05:00').getTime()
const ACCT = { id: 'acct1', sellerId: 'SELLER1' }

function cursor(stream: string, over: Partial<CursorState> = {}): CursorState {
  return {
    id: `c-${stream}`, accountId: 'acct1', stream, windowStart: new Date(NOW - HOUR), windowEnd: null, requestStart: null,
    phase: 'IDLE', reportId: null, reportDocumentId: null, reportRequestedAt: null, requestAttempts: 0, rowOffset: 0,
    totalGroups: null, leaseOwner: null, leaseUntil: null, lastAttemptAt: null, lastAdvancedAt: new Date(NOW - HOUR),
    lastSuccessAt: new Date(NOW - HOUR), consecutiveFailures: 0, lastError: null, lastFailureAt: null, ...over,
  }
}

const evalC = (cs: CursorState[]) => evaluateSyncHealth(buildStreamHealth([ACCT], cs), NOW)

describe('evaluateSyncHealth', () => {
  it('fresh cursors (even with no orders in a quiet period) → no problems', () => {
    expect(evalC([cursor('afn-orders'), cursor('afn-shipments')])).toEqual([])
  })

  it('> 6h behind the committed mark → stale; just under 6h → fine', () => {
    const p = evalC([cursor('afn-orders', { windowStart: new Date(NOW - 6 * HOUR - 60_000), lastAdvancedAt: new Date(NOW - 7 * HOUR) }), cursor('afn-shipments')])
    expect(p).toEqual([expect.objectContaining({ kind: 'stale', stream: 'afn-orders', key: 'acct1:afn-orders:stale' })])
    expect(evalC([cursor('afn-orders', { windowStart: new Date(NOW - 6 * HOUR + 60_000) }), cursor('afn-shipments')])).toEqual([])
  })

  it('a seeded stream that never committed counts as stale; while advancing it is reported as catching up', () => {
    const seeded = evalC([cursor('afn-orders', { windowStart: AFN_SEED, lastAdvancedAt: null }), cursor('afn-shipments')])
    expect(seeded[0]).toMatchObject({ kind: 'stale' })
    const backfill = evalC([cursor('afn-orders', { windowStart: new Date('2026-12-09T05:00:00Z'), lastAdvancedAt: new Date(NOW - 10 * 60_000) }), cursor('afn-shipments')])
    expect(backfill[0]).toMatchObject({ kind: 'catching-up', key: 'acct1:afn-orders:stale' })
    expect(backfill[0].message).toMatch(/catching up/)
  })

  it('≥3 consecutive failures on either stream → failing', () => {
    const p = evalC([cursor('afn-orders'), cursor('afn-shipments', { consecutiveFailures: 3, lastError: 'SP-API error (403)' })])
    expect(p).toEqual([expect.objectContaining({ kind: 'failing', stream: 'afn-shipments' })])
    expect(evalC([cursor('afn-orders', { consecutiveFailures: 2 }), cursor('afn-shipments')])).toEqual([])
  })

  it('empty cursor table → every stream reported as never-ran', () => {
    expect(evalC([]).map(p => p.kind)).toEqual(['never-ran', 'never-ran'])
  })
})

describe('alert suppression', () => {
  const p = evalC([cursor('afn-orders', { windowStart: AFN_SEED, lastAdvancedAt: null }), cursor('afn-shipments')])
  it('alerts once, suppresses the same problems for 12h, re-alerts after 12h or on a new problem', () => {
    expect(shouldAlert(p, null, NOW)).toBe(true)
    expect(shouldAlert(p, { at: new Date(NOW - HOUR), keys: p.map(x => x.key) }, NOW)).toBe(false)
    expect(shouldAlert(p, { at: new Date(NOW - 12 * HOUR), keys: p.map(x => x.key) }, NOW)).toBe(true)
    expect(shouldAlert(p, { at: new Date(NOW - HOUR), keys: ['other'] }, NOW)).toBe(true)
    expect(shouldAlert([], null, NOW)).toBe(false)
  })
})

describe('runSyncWatchdog', () => {
  function deps(over: Partial<WatchdogDeps> = {}): WatchdogDeps & { sent: unknown[] } {
    const sent: unknown[] = []
    return {
      sent,
      loadAccounts: async () => [ACCT],
      loadCursors: async () => [cursor('afn-orders', { windowStart: new Date(NOW - 8 * HOUR), lastAdvancedAt: new Date(NOW - 8 * HOUR) }), cursor('afn-shipments')],
      loadLastAlert: async () => null,
      sendEmail: async m => { sent.push(m) },
      now: () => NOW,
      ...over,
    }
  }

  it('sends one email for > 6h stale and records the keys', async () => {
    const d = deps()
    const r = await runSyncWatchdog(d)
    expect(r).toMatchObject({ alertSent: true, alertKeys: ['acct1:afn-orders:stale'] })
    expect(d.sent).toHaveLength(1)
    expect((d.sent[0] as { html: string }).html).toMatch(/EST/) // America/New_York time
  })

  it('works when the cursor table is missing (query throws)', async () => {
    const d = deps({ loadCursors: async () => { throw new Error('relation "amazon_sync_cursors" does not exist') } })
    const r = await runSyncWatchdog(d)
    expect(r.alertSent).toBe(true)
    expect(r.cursorLoadError).toMatch(/does not exist/)
  })

  it('propagates email failures (so the run is FAILED and the alert is retried)', async () => {
    await expect(runSyncWatchdog(deps({ sendEmail: async () => { throw new Error('Resend down') } }))).rejects.toThrow('Resend down')
  })
})

describe('GET /api/cron/sync-watchdog', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    process.env.CRON_SECRET = 'test-secret'
    mockPrisma.cronRun.create.mockResolvedValue({ id: 'run1' })
    mockPrisma.cronRun.updateMany.mockResolvedValue({ count: 1 })
    mockPrisma.cronRun.findFirst.mockResolvedValue(null)
    mockPrisma.amazonAccount.findMany.mockResolvedValue([ACCT])
    mockPrisma.amazonSyncCursor.findMany.mockResolvedValue([]) // empty table → never-ran
  })
  const req = () => new NextRequest('http://localhost/api/cron/sync-watchdog', { headers: { authorization: 'Bearer test-secret' } })

  it('treats Resend returning {error} (it does not throw) as a failed run', async () => {
    mockSend.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'domain not verified' } })
    const res = await GET(req())
    expect(res.status).toBe(500)
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ from: 'Open Line Mobility <maurice@openline.us>', to: 'maurice@openline.us' }))
    const failed = mockPrisma.cronRun.updateMany.mock.calls.find(c => c[0].data.status === 'FAILED' && c[0].where.id === 'run1')
    expect(failed?.[0].data.error).toMatch(/domain not verified/)
  })

  it('uses SYNC_ALERT_EMAIL and completes when Resend accepts', async () => {
    process.env.SYNC_ALERT_EMAIL = 'ops@example.com'
    mockSend.mockResolvedValue({ data: { id: 'em1' }, error: null })
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@example.com' }))
    delete process.env.SYNC_ALERT_EMAIL
  })
})
