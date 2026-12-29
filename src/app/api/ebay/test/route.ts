/**
 * POST /api/ebay/test — verify the connection by minting a token + a tiny order
 * fetch. Records lastTested result.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { getActiveEbayCredential, ebayGetOrders } from '@/lib/ebay/client'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const cred = await getActiveEbayCredential()
  if (!cred) return NextResponse.json({ ok: false, error: 'No eBay credentials saved' }, { status: 400 })
  if (!cred.refreshTokenEnc) return NextResponse.json({ ok: false, error: 'Not connected — click Connect to eBay first' }, { status: 400 })

  try {
    const since = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const orders = await ebayGetOrders(cred, since, 10)
    await prisma.ebayCredential.update({ where: { id: cred.id }, data: { lastTestedAt: new Date(), lastTestOk: true } })
    return NextResponse.json({ ok: true, recentOrders: orders.length })
  } catch (e) {
    await prisma.ebayCredential.update({ where: { id: cred.id }, data: { lastTestedAt: new Date(), lastTestOk: false } }).catch(() => {})
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : 'Connection failed' }, { status: 502 })
  }
}
