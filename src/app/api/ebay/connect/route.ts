/**
 * GET /api/ebay/connect — redirect the seller to eBay's consent screen.
 * eBay then redirects to the RuName's configured URL (our /api/ebay/callback).
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { ebayAuthorizeUrl } from '@/lib/ebay/oauth'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const cred = await prisma.ebayCredential.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })
  if (!cred) return NextResponse.json({ error: 'Save your eBay app credentials first' }, { status: 400 })
  return NextResponse.redirect(ebayAuthorizeUrl(cred, cred.id))
}
