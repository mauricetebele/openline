import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { refreshAllShipStationStores } from '@/lib/shipstation/store-refresh'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

/**
 * POST /api/shipstation/refresh
 *
 * Triggers a ShipStation V1 store refresh for ALL stores (POST /stores/refreshstore
 * with no storeId), then reports each store's refresh status from GET /stores.
 * The refresh logic lives in lib/shipstation/store-refresh (shared with the
 * Auto Process cron).
 */
export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const result = await refreshAllShipStationStores()
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }
  return NextResponse.json(result)
}
