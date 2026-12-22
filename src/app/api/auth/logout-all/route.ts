/**
 * POST /api/auth/logout-all  (ADMIN only)
 * Signs out every OTHER session: sets StoreSettings.sessionsInvalidBefore to the
 * server's current second so every __session issued earlier is rejected (and the
 * sliding renewal can't revive it, since /api/auth/me gates on getAuthUser).
 * The calling admin stays signed in — we re-mint their cookie with a fresh iat.
 */
import { NextResponse } from 'next/server'
import { getAuthUser, invalidateSessionCutoffCache } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { signSessionToken, sessionCookieOpts, roleCookieOpts, rolesCookieValue } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (user.role !== 'ADMIN') return NextResponse.json({ error: 'Admins only' }, { status: 403 })

  // Truncate to the second: a freshly-signed JWT's iat (whole seconds) for the
  // current second must still pass (iat*1000 == cutoff, not < cutoff).
  const cutoff = new Date(Math.floor(Date.now() / 1000) * 1000)
  await prisma.storeSettings.upsert({
    where:  { id: 'singleton' },
    update: { sessionsInvalidBefore: cutoff },
    create: { id: 'singleton', sessionsInvalidBefore: cutoff },
  })
  invalidateSessionCutoffCache()

  // Keep the acting admin signed in with a fresh session.
  const res = NextResponse.json({ ok: true, at: cutoff.toISOString() })
  res.cookies.set('__session', signSessionToken({ uid: user.uid, email: user.email, name: user.name }), sessionCookieOpts)
  res.cookies.set('__role', user.role, roleCookieOpts)
  res.cookies.set('__roles', rolesCookieValue(user.role, user.secondaryRoles), roleCookieOpts)
  return res
}
