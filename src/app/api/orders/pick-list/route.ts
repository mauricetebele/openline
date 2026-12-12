/**
 * GET /api/orders/pick-list?orderIds=id1,id2,...
 * Returns order + item + reservation data for the printable pick list.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { loadPickListOrders } from '@/lib/pick-list-data'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const raw = req.nextUrl.searchParams.get('orderIds') ?? ''
  const orderIds = raw.split(',').map(s => s.trim()).filter(Boolean)
  if (orderIds.length === 0) return NextResponse.json({ orders: [] })
  if (orderIds.length > 1000) return NextResponse.json({ error: 'Max 1000 orders per pick list' }, { status: 400 })

  return NextResponse.json({ orders: await loadPickListOrders(orderIds) })
}
