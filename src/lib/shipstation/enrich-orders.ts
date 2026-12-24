/**
 * Core ShipStation enrichment logic — reusable by both the cron and the
 * streaming UI endpoint.
 *
 * Finds local MFN orders missing address / ssOrderId, bulk-fetches recent
 * ShipStation orders, matches by orderNumber → amazonOrderId, and updates
 * the local DB.
 */
import { prisma } from '@/lib/prisma'
import { decrypt } from '@/lib/crypto'
import { ShipStationClient, type SSOrder } from '@/lib/shipstation/client'

/**
 * Enrich a single order's address from ShipStation. Call this at label-save
 * time — ShipStation must have the address if a label was just purchased.
 * Returns true if the order was updated.
 */
export async function enrichSingleOrderAddress(orderId: string, amazonOrderId: string): Promise<boolean> {
  const ssAccount = await prisma.shipStationAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { apiKeyEnc: true, apiSecretEnc: true },
  })
  if (!ssAccount) return false

  const ssClient = new ShipStationClient(
    decrypt(ssAccount.apiKeyEnc),
    ssAccount.apiSecretEnc ? decrypt(ssAccount.apiSecretEnc) : '',
  )

  const ssOrder = await ssClient.findOrderByNumber(amazonOrderId)
  if (!ssOrder?.shipTo) return false

  const st = ssOrder.shipTo
  await prisma.order.update({
    where: { id: orderId },
    data: {
      ssOrderId:      ssOrder.orderId,
      shipToName:     st.name       || null,
      shipToAddress1: st.street1    || null,
      shipToAddress2: st.street2    || null,
      shipToCity:     st.city       || null,
      shipToState:    st.state      || null,
      shipToPostal:   st.postalCode || null,
      shipToCountry:  st.country    || null,
      shipToPhone:    st.phone      || null,
    },
  })
  return true
}

export interface EnrichResult {
  enriched: number   // orders that got ssOrderId set
  addresses: number  // orders that got address fields set
  total: number      // total orders needing enrichment
  lookups: number    // individual ShipStation lookups made this run
  deferred: number   // orders not looked at this run (cap/deadline) — rotated into later runs
  deadlineReached: boolean
}

/** Flush an array of updates to the DB in batches of 50, then clear it. */
async function flushUpdates(updates: { id: string; data: Record<string, unknown> }[]) {
  if (updates.length === 0) return
  const BATCH_SIZE = 50
  for (let b = 0; b < updates.length; b += BATCH_SIZE) {
    const batch = updates.slice(b, b + BATCH_SIZE)
    await prisma.$transaction(
      batch.map(u => prisma.order.update({ where: { id: u.id }, data: u.data })),
    )
  }
  updates.length = 0
}

function addressData(ssOrder: SSOrder, setSsId: boolean): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  if (setSsId) data.ssOrderId = ssOrder.orderId
  if (ssOrder.shipTo) {
    const st = ssOrder.shipTo
    data.shipToName     = st.name       || null
    data.shipToAddress1 = st.street1    || null
    data.shipToAddress2 = st.street2    || null
    data.shipToCity     = st.city       || null
    data.shipToState    = st.state      || null
    data.shipToPostal   = st.postalCode || null
    data.shipToCountry  = st.country    || null
    data.shipToPhone    = st.phone      || null
  }
  return data
}

const RECENT_MS = 48 * 60 * 60 * 1000

/**
 * Choose up to `cap` orders for individual lookups this run. Recent orders
 * (last 48h — the ones the warehouse is about to ship) get up to half the cap,
 * newest first; the rest of the cap rotates through the older backlog by
 * `runIndex`, so orders that never match in ShipStation can't starve the
 * others and every order is retried periodically — without any new columns.
 */
export function pickRotating<T extends { id: string; purchaseDate: Date }>(list: T[], cap: number, runIndex: number, nowMs: number): T[] {
  if (cap <= 0 || list.length === 0) return []
  if (list.length <= cap) return list
  const recent = list.filter(o => nowMs - o.purchaseDate.getTime() <= RECENT_MS)
    .sort((a, b) => b.purchaseDate.getTime() - a.purchaseDate.getTime())
    .slice(0, Math.ceil(cap / 2))
  const taken = new Set(recent.map(o => o.id))
  const rest = list.filter(o => !taken.has(o.id)).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const slots = cap - recent.length
  if (rest.length <= slots) return [...recent, ...rest]
  const start = (((runIndex * slots) % rest.length) + rest.length) % rest.length
  const rotated: T[] = []
  for (let i = 0; i < slots; i++) rotated.push(rest[(start + i) % rest.length])
  return [...recent, ...rotated]
}

export interface EnrichOptions {
  /** Absolute epoch-ms: no ShipStation call starts (or waits) past this. */
  deadlineMs: number
  /** Max individual ShipStation lookups this run (default 40). */
  maxLookups?: number
  /** Rotation index; defaults to the 10-minute slot of `now`. */
  runIndex?: number
  now?: () => number
  onProgress?: (msg: string) => void
}

/**
 * Enrich MFN orders for a single account (cron path). Bounded: every list call
 * and lookup checks `deadlineMs`, and individual lookups are capped per run and
 * rotated. Safe to call even when no SS credentials exist (returns zeros).
 */
export async function enrichOrdersFromShipStation(
  accountId: string,
  opts: EnrichOptions,
): Promise<EnrichResult> {
  const log = opts.onProgress ?? (() => {})
  const now = opts.now ?? (() => Date.now())
  const cap = opts.maxLookups ?? 40
  const runIndex = opts.runIndex ?? Math.floor(now() / (10 * 60 * 1000))
  const left = () => opts.deadlineMs - now()
  const empty: EnrichResult = { enriched: 0, addresses: 0, total: 0, lookups: 0, deferred: 0, deadlineReached: false }

  // Load active ShipStation credentials
  const ssAccount = await prisma.shipStationAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { apiKeyEnc: true, apiSecretEnc: true },
  })
  if (!ssAccount) return empty

  const ssClient = new ShipStationClient(
    decrypt(ssAccount.apiKeyEnc),
    ssAccount.apiSecretEnc ? decrypt(ssAccount.apiSecretEnc) : '',
  ).setDeadline(opts.deadlineMs)

  // Find MFN orders missing address or ssOrderId (limit to last 90 days to
  // keep volume manageable — older orders are unlikely to need urgent fixes).
  const cutoff = new Date(now() - 90 * 24 * 60 * 60 * 1000)
  const localOrders = await prisma.order.findMany({
    where: {
      accountId,
      orderSource: { in: ['amazon', 'backmarket'] },
      fulfillmentChannel: { not: 'AFN' },
      purchaseDate: { gte: cutoff },
      OR: [
        { shipToPostal: null },
        { shipToCity: null },
        { ssOrderId: null },
      ],
    },
    select: { id: true, amazonOrderId: true, shipToPostal: true, shipToCity: true, ssOrderId: true, purchaseDate: true },
  })

  // Filter to only those actually needing enrichment
  const toEnrich = localOrders.filter(o => !o.shipToPostal || !o.shipToCity || !o.ssOrderId)
  if (toEnrich.length === 0) return empty

  log(`[enrich-ss] ${toEnrich.length} orders need enrichment`)

  const onlyNeedSsId = toEnrich.filter(o => o.shipToPostal && o.shipToCity && !o.ssOrderId)
  const needAddress  = toEnrich.filter(o => !o.shipToPostal || !o.shipToCity)

  let enriched = 0
  let addresses = 0
  let lookups = 0
  let deadlineReached = false
  const updates: { id: string; data: Record<string, unknown> }[] = []
  const handled = new Set<string>()

  // 1) Bulk path: one paged list call matches many address-needing orders at
  //    once. The list window starts just before the oldest order we need, and
  //    paging stops early if the time budget runs low.
  let unmatched: typeof toEnrich = []
  if (needAddress.length > 0) {
    if (left() < 30_000) {
      deadlineReached = true
      unmatched = needAddress
    } else {
      const oldest = Math.min(...needAddress.map(o => o.purchaseDate.getTime()))
      const modifyDateStart = new Date(Math.max(now() - 60 * 24 * 60 * 60 * 1000, oldest - 2 * 24 * 60 * 60 * 1000)).toISOString()
      let ssOrders: SSOrder[] = []
      try {
        ssOrders = await ssClient.listOrders({ modifyDateStart, stopBeforeMs: opts.deadlineMs - 20_000 })
      } catch (e) {
        log(`[enrich-ss] list call failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      const ssMap = new Map(ssOrders.map(o => [o.orderNumber, o]))
      log(`[enrich-ss] fetched ${ssOrders.length} SS orders for matching`)
      for (const o of needAddress) {
        const ssOrder = ssMap.get(o.amazonOrderId)
        if (!ssOrder) { unmatched.push(o); continue }
        const data = addressData(ssOrder, !o.ssOrderId)
        updates.push({ id: o.id, data })
        handled.add(o.id)
        if ('ssOrderId' in data) enriched++
        if ('shipToCity' in data) addresses++
      }
      await flushUpdates(updates)
      log(`[enrich-ss] bulk matched ${handled.size}, ${unmatched.length} unmatched`)
    }
  }

  // 2) Individual lookups: capped per run and rotated (see pickRotating).
  const candidates = [...unmatched, ...onlyNeedSsId]
  const chosen = pickRotating(candidates, cap, runIndex, now())
  for (const o of chosen) {
    if (left() < 10_000) { deadlineReached = true; break }
    lookups++
    try {
      const ssOrder = await ssClient.findOrderByNumber(o.amazonOrderId)
      handled.add(o.id)
      if (!ssOrder) continue
      const needsAddr = !o.shipToPostal || !o.shipToCity
      const data = needsAddr ? addressData(ssOrder, true) : { ssOrderId: ssOrder.orderId }
      updates.push({ id: o.id, data })
      if ('ssOrderId' in data) enriched++
      if ('shipToCity' in data) addresses++
    } catch (e) {
      handled.add(o.id)
      if (left() < 10_000) { deadlineReached = true; break }
      log(`[enrich-ss] lookup failed for ${o.amazonOrderId}: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (updates.length >= 50) await flushUpdates(updates)
  }
  await flushUpdates(updates)

  const deferred = toEnrich.length - handled.size
  log(`[enrich-ss] done — enriched=${enriched} addresses=${addresses} lookups=${lookups} deferred=${deferred}${deadlineReached ? ' (deadline)' : ''}`)

  return { enriched, addresses, total: toEnrich.length, lookups, deferred, deadlineReached }
}
