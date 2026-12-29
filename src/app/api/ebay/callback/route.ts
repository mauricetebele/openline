/**
 * GET /api/ebay/callback?code=&state= — eBay OAuth redirect target.
 * Exchanges the consent code for a refresh token and stores it, then returns the
 * user to Settings. (Register this URL under your eBay RuName.)
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { encrypt } from '@/lib/crypto'
import { ebayExchangeCode } from '@/lib/ebay/oauth'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const base = process.env.NEXT_PUBLIC_APP_URL || req.nextUrl.origin
  const settings = `${base}/settings?section=ebay`
  const code = req.nextUrl.searchParams.get('code')
  if (!code) return NextResponse.redirect(`${settings}&ebay=error`)

  const cred = await prisma.ebayCredential.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })
  if (!cred) return NextResponse.redirect(`${settings}&ebay=error`)

  try {
    const t = await ebayExchangeCode(cred, code)
    await prisma.ebayCredential.update({
      where: { id: cred.id },
      data: {
        refreshTokenEnc: t.refresh_token ? encrypt(t.refresh_token) : cred.refreshTokenEnc,
        refreshTokenExpiresAt: t.refresh_token_expires_in ? new Date(Date.now() + t.refresh_token_expires_in * 1000) : null,
        accessToken: t.access_token,
        accessTokenExpiresAt: new Date(Date.now() + (t.expires_in ?? 7200) * 1000),
      },
    })
    return NextResponse.redirect(`${settings}&ebay=connected`)
  } catch (e) {
    console.error('[ebay/callback] token exchange failed', e)
    return NextResponse.redirect(`${settings}&ebay=error`)
  }
}
