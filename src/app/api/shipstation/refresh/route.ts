import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { decrypt } from '@/lib/crypto'
import { ShipStationClient, type SSStore } from '@/lib/shipstation/client'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

/**
 * POST /api/shipstation/refresh
 *
 * Triggers a ShipStation V1 store refresh for ALL stores (POST /stores/refreshstore
 * with no storeId), then reports each store's refresh status from GET /stores.
 * Rate limit is 40 req/min, so this makes at most:
 *   1 refresh + up to 3 GET /stores + up to MAX_STATUS_FALLBACK getrefreshstatus calls.
 */

const POLL_DELAYS_MS = [2_500, 4_000, 5_000] // brief polling while a refresh is in progress
const MAX_STATUS_FALLBACK = 5

export interface StoreRefreshInfo {
  storeId: number
  name: string
  marketplace: string | null
  refreshStatus: string | null
  refreshDate: string | null
  lastRefreshAttempt: string | null
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

function isInProgress(status: string | null | undefined): boolean {
  if (!status) return false
  return /refreshing|updating|in progress|pending|queued|started/i.test(status)
}

function toInfo(s: SSStore): StoreRefreshInfo {
  return {
    storeId: s.storeId,
    name: s.storeName,
    marketplace: s.marketplaceName ?? null,
    refreshStatus: s.refreshStatus ?? null,
    refreshDate: s.refreshDate ?? null,
    lastRefreshAttempt: s.lastRefreshAttempt ?? null,
  }
}

export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const account = await prisma.shipStationAccount.findFirst({
    where: { isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { apiKeyEnc: true, apiSecretEnc: true, v2ApiKeyEnc: true },
  })
  if (!account) {
    return NextResponse.json(
      { error: 'ShipStation is not connected — connect an account in ShipStation Settings.' },
      { status: 400 },
    )
  }

  let client: ShipStationClient
  try {
    client = new ShipStationClient(
      decrypt(account.apiKeyEnc),
      account.apiSecretEnc ? decrypt(account.apiSecretEnc) : '',
      account.v2ApiKeyEnc ? decrypt(account.v2ApiKeyEnc) : null,
    )
  } catch {
    return NextResponse.json(
      { error: 'ShipStation credentials could not be read — re-save them in ShipStation Settings.' },
      { status: 500 },
    )
  }
  if (!client.hasV1Auth) {
    return NextResponse.json(
      { error: 'ShipStation V1 API key/secret is not configured — store refresh requires V1 credentials (ShipStation Settings).' },
      { status: 400 },
    )
  }

  // 1. Kick off the refresh for all stores.
  let refreshMessage: string
  try {
    const r = await client.refreshAllStores()
    refreshMessage = r?.message || 'A store refresh has been initiated.'
  } catch (err) {
    return NextResponse.json(
      { error: `ShipStation refresh failed: ${err instanceof Error ? err.message : 'unknown error'}` },
      { status: 502 },
    )
  }

  // 2. Read store statuses (one GET /stores covers every store); poll briefly
  //    while any store still reports an in-progress refresh.
  let stores: StoreRefreshInfo[] = []
  let statusError: string | null = null
  for (let i = 0; i < POLL_DELAYS_MS.length; i++) {
    await sleep(POLL_DELAYS_MS[i])
    try {
      stores = (await client.listStores()).map(toInfo)
      statusError = null
    } catch (err) {
      statusError = err instanceof Error ? err.message : 'Failed to read store statuses'
      break
    }
    if (!stores.some(s => isInProgress(s.refreshStatus))) break
  }

  // 3. Only if GET /stores didn't include a status, ask per store (capped).
  const missing = stores.filter(s => !s.refreshStatus).slice(0, MAX_STATUS_FALLBACK)
  for (const s of missing) {
    try {
      const st = await client.getStoreRefreshStatus(s.storeId)
      s.refreshStatus = st.refreshStatus ?? null
      s.refreshDate = st.refreshDate ?? s.refreshDate
      s.lastRefreshAttempt = st.lastRefreshAttempt ?? s.lastRefreshAttempt
    } catch { /* keep what we have */ }
  }

  return NextResponse.json({
    ok: true,
    message: refreshMessage,
    inProgress: stores.some(s => isInProgress(s.refreshStatus)),
    stores,
    statusError,
  })
}
