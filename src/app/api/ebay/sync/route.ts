/**
 * POST /api/ebay/sync  { accountId, sinceDays? }
 * Pull recent eBay orders into the Order table (orderSource 'ebay') under the
 * given store account so they appear in the fulfillment grid.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { syncEbayOrders } from '@/lib/ebay/sync-orders'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { accountId, sinceDays } = (await req.json().catch(() => ({}))) as { accountId?: string; sinceDays?: number }
  if (!accountId) return NextResponse.json({ error: 'accountId (store) required' }, { status: 400 })
  try {
    const result = await syncEbayOrders(accountId, { sinceDays: typeof sinceDays === 'number' ? sinceDays : 30 })
    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : 'Sync failed' }, { status: 502 })
  }
}
