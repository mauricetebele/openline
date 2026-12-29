/**
 * eBay app credentials (one active row).
 *  GET    → connection status (never returns secrets)
 *  POST   { appId, certId, devId?, ruName, environment? } → save app creds
 *  DELETE → disconnect (remove credential)
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { encrypt } from '@/lib/crypto'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const c = await prisma.ebayCredential.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })
  if (!c) return NextResponse.json({ configured: false, connected: false })
  return NextResponse.json({
    configured: true,
    connected: !!c.refreshTokenEnc,
    environment: c.environment,
    appId: c.appId,
    ruName: c.ruName,
    ebayUser: c.ebayUser,
    refreshTokenExpiresAt: c.refreshTokenExpiresAt,
    lastTestedAt: c.lastTestedAt,
    lastTestOk: c.lastTestOk,
  })
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const b = (await req.json().catch(() => ({}))) as { appId?: string; certId?: string; devId?: string; ruName?: string; environment?: string }
  if (!b.appId?.trim() || !b.certId?.trim() || !b.ruName?.trim()) {
    return NextResponse.json({ error: 'appId, certId and ruName are required' }, { status: 400 })
  }
  const environment = b.environment === 'sandbox' ? 'sandbox' : 'production'
  const existing = await prisma.ebayCredential.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })

  if (existing) {
    // Changing the app id invalidates any existing token → force a reconnect.
    const appChanged = existing.appId !== b.appId.trim()
    await prisma.ebayCredential.update({
      where: { id: existing.id },
      data: {
        appId: b.appId.trim(), certIdEnc: encrypt(b.certId.trim()), devId: b.devId?.trim() || null,
        ruName: b.ruName.trim(), environment,
        ...(appChanged ? { refreshTokenEnc: null, refreshTokenExpiresAt: null, accessToken: null, accessTokenExpiresAt: null, ebayUser: null } : {}),
      },
    })
  } else {
    await prisma.ebayCredential.create({
      data: { appId: b.appId.trim(), certIdEnc: encrypt(b.certId.trim()), devId: b.devId?.trim() || null, ruName: b.ruName.trim(), environment },
    })
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  await prisma.ebayCredential.deleteMany({})
  return NextResponse.json({ ok: true })
}
