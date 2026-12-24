/**
 * ShipStation enrichment (cron path): a real deadline over every list call and
 * lookup, a per-run cap, and rotation so never-matching orders can't starve others.
 */
const mockPrisma = {
  shipStationAccount: { findFirst: jest.fn() },
  order: { findMany: jest.fn(), update: jest.fn() },
  $transaction: jest.fn(),
}
jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }))
jest.mock('@/lib/crypto', () => ({ decrypt: (s: string) => s }))

let clock = 0
const lookups: string[] = []
const listCalls: { modifyDateStart?: string; stopBeforeMs?: number }[] = []
let listOrdersImpl: () => Promise<unknown[]> = async () => []
jest.mock('@/lib/shipstation/client', () => ({
  ShipStationClient: jest.fn().mockImplementation(() => {
    const c: Record<string, unknown> = {}
    Object.assign(c, {
      setDeadline: jest.fn(() => c),
      listOrders: jest.fn(async (o: { modifyDateStart?: string; stopBeforeMs?: number }) => { listCalls.push(o); clock += 20_000; return listOrdersImpl() }),
      findOrderByNumber: jest.fn(async (n: string) => { lookups.push(n); clock += 5_000; return null }),
    })
    return c
  }),
}))

import { enrichOrdersFromShipStation, pickRotating } from '@/lib/shipstation/enrich-orders'

const NOW = new Date('2026-12-22T23:30:00Z').getTime()
const DAY = 86_400_000

function neverMatching(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: `o${String(i).padStart(4, '0')}`, amazonOrderId: `111-${i}`, shipToPostal: '33601', shipToCity: 'TAMPA', ssOrderId: null,
    purchaseDate: new Date(NOW - (10 + (i % 60)) * DAY),
  }))
}

beforeEach(() => {
  jest.clearAllMocks()
  clock = NOW
  lookups.length = 0
  listCalls.length = 0
  listOrdersImpl = async () => []
  mockPrisma.shipStationAccount.findFirst.mockResolvedValue({ apiKeyEnc: 'k', apiSecretEnc: 's' })
  mockPrisma.$transaction.mockResolvedValue([])
})

it('stops individual lookups before the deadline (645 never-matching orders)', async () => {
  mockPrisma.order.findMany.mockResolvedValue(neverMatching(645))
  const r = await enrichOrdersFromShipStation('acct1', { deadlineMs: NOW + 60_000, maxLookups: 1000, now: () => clock })
  expect(r.deadlineReached).toBe(true)
  expect(clock).toBeLessThanOrEqual(NOW + 60_000)
  expect(r.lookups).toBeLessThan(645)
  expect(r.deferred).toBe(645 - r.lookups)
})

it('caps lookups per run and rotates through the backlog across runs', async () => {
  mockPrisma.order.findMany.mockResolvedValue(neverMatching(645))
  const r1 = await enrichOrdersFromShipStation('acct1', { deadlineMs: NOW + 240_000, maxLookups: 40, runIndex: 0, now: () => clock })
  const first = [...lookups]
  lookups.length = 0; clock = NOW
  await enrichOrdersFromShipStation('acct1', { deadlineMs: NOW + 240_000, maxLookups: 40, runIndex: 1, now: () => clock })
  expect(r1.lookups).toBe(40)
  expect(first).toHaveLength(40)
  expect(lookups).toHaveLength(40)
  expect(lookups.filter(x => first.includes(x))).toHaveLength(0)
  // Over enough runs every order gets a turn.
  const seen = new Set<string>()
  const list = neverMatching(645)
  for (let run = 0; run < Math.ceil(645 / 40); run++) for (const o of pickRotating(list, 40, run, NOW)) seen.add(o.id)
  expect(seen.size).toBe(645)
})

it('recent orders get priority over the never-matching backlog', () => {
  const list = [...neverMatching(100), { id: 'zz-new', amazonOrderId: 'NEW', purchaseDate: new Date(NOW - 3_600_000) }]
  expect(pickRotating(list, 10, 7, NOW).map(o => o.id)).toContain('zz-new')
})

it('the bulk list call is bounded by the deadline and skipped when too little time is left', async () => {
  mockPrisma.order.findMany.mockResolvedValue([{ id: 'a1', amazonOrderId: 'A1', shipToPostal: null, shipToCity: null, ssOrderId: null, purchaseDate: new Date(NOW - 2 * DAY) }])
  await enrichOrdersFromShipStation('acct1', { deadlineMs: NOW + 200_000, now: () => clock })
  expect(listCalls).toHaveLength(1)
  expect(listCalls[0].stopBeforeMs).toBe(NOW + 200_000 - 20_000)
  // List window starts just before the oldest order needing an address, not a flat 60 days.
  expect(new Date(listCalls[0].modifyDateStart!).getTime()).toBe(NOW - 4 * DAY)
  listCalls.length = 0; clock = NOW
  await enrichOrdersFromShipStation('acct1', { deadlineMs: NOW + 20_000, now: () => clock })
  expect(listCalls).toHaveLength(0)
})
