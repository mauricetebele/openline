/**
 * Call this at the top of every API route to get the verified user.
 * Returns null if the session cookie is missing or invalid.
 *
 * Supports two auth methods:
 *   1. Bearer token (Authorization header) — Firebase ID token verified via Admin SDK
 *   2. Session cookie (__session) — JWT verified with SESSION_SECRET
 *
 * Usage:
 *   const user = await getAuthUser()
 *   if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
 */
import { cookies, headers } from 'next/headers'
import jwt from 'jsonwebtoken'
import { prisma } from './prisma'
import { adminAuth } from './firebase-admin'

const SESSION_SECRET = process.env.SESSION_SECRET!

// Global sign-out cutoff — any __session JWT issued (iat) before
// StoreSettings.sessionsInvalidBefore is rejected, forcing re-login. Set by the
// admin "Log Out All Sessions" button. Cached briefly so it isn't a per-request
// DB read; the mutation clears this cache in its own instance, others pick it up
// within the TTL.
let _cutoffCache: { ms: number; at: number } | null = null
const CUTOFF_TTL_MS = 20_000
export function invalidateSessionCutoffCache(): void { _cutoffCache = null }
async function sessionsInvalidBeforeMs(): Promise<number> {
  const now = Date.now()
  if (_cutoffCache && now - _cutoffCache.at < CUTOFF_TTL_MS) return _cutoffCache.ms
  let ms = 0
  try {
    const s = await prisma.storeSettings.findUnique({
      where: { id: 'singleton' }, select: { sessionsInvalidBefore: true },
    })
    ms = s?.sessionsInvalidBefore ? s.sessionsInvalidBefore.getTime() : 0
  } catch { /* best-effort — never lock everyone out on a DB hiccup */ }
  _cutoffCache = { ms, at: now }
  return ms
}

export interface AuthUser {
  uid: string
  email: string
  dbId: string       // our internal User.id
  role: string       // ADMIN | EMPLOYEE | REVIEWER | CLIENT | RESOLUTION_PROVIDER | VENDOR | MARKETPLACE_CS
  // Extra roles granted on top of `role` — access = union of all roles' privileges.
  secondaryRoles: string[]
  name: string
  canAccessOli: boolean
  canAccessMail: boolean
  canViewPurchaseOrders: boolean
  vendorId: string | null
}

async function resolveDbUser(decoded: { uid: string; email: string; name: string }): Promise<AuthUser | null> {
  let user = await prisma.user.findUnique({ where: { firebaseUid: decoded.uid } })

  if (!user) {
    user = await prisma.user.upsert({
      where: { email: decoded.email },
      update: { firebaseUid: decoded.uid },
      create: {
        email: decoded.email,
        firebaseUid: decoded.uid,
        name: decoded.name ?? decoded.email.split('@')[0],
        role: 'REVIEWER',
      },
    })
  }

  // Track last activity for the "active sessions" list — throttled to ≤ once/min
  // per user so it isn't a write on every request.
  if (!user.lastSeenAt || Date.now() - user.lastSeenAt.getTime() > 60_000) {
    await prisma.user.update({ where: { id: user.id }, data: { lastSeenAt: new Date() } }).catch(() => {})
  }

  return {
    uid: decoded.uid,
    email: decoded.email,
    dbId: user.id,
    role: user.role,
    secondaryRoles: user.secondaryRoles ?? [],
    name: user.name,
    canAccessOli: user.canAccessOli,
    canAccessMail: user.canAccessMail,
    canViewPurchaseOrders: user.canViewPurchaseOrders,
    vendorId: user.vendorId ?? null,
  }
}

export async function getAuthUser(): Promise<AuthUser | null> {
  // 1. Check for Bearer token (mobile app / API clients)
  const headerStore = headers()
  const authHeader = headerStore.get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7)
    try {
      const fbUser = await adminAuth.verifyIdToken(idToken)
      return resolveDbUser({
        uid: fbUser.uid,
        email: fbUser.email ?? '',
        name: fbUser.name ?? fbUser.email?.split('@')[0] ?? '',
      })
    } catch {
      // Invalid or expired Firebase ID token — don't fall through to cookie
      return null
    }
  }

  // 2. Fall back to session cookie (web app)
  const cookieStore = cookies()
  const sessionCookie = cookieStore.get('__session')?.value

  if (!sessionCookie) return null

  try {
    const decoded = jwt.verify(sessionCookie, SESSION_SECRET) as {
      uid: string
      email: string
      name: string
      iat?: number
    }

    // Reject sessions issued before the global sign-out cutoff.
    if (decoded.iat != null) {
      const cutoffMs = await sessionsInvalidBeforeMs()
      if (decoded.iat * 1000 < cutoffMs) return null
    }

    return resolveDbUser(decoded)
  } catch {
    // Token expired, tampered, or wrong secret
    return null
  }
}
