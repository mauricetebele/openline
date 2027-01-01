import { NextResponse } from 'next/server'
import { hasRole } from '@/lib/auth-helpers'
import type { AuthUser } from '@/lib/get-auth-user'

/** Owner/admin gate: primary or secondary ADMIN. */
export function requireRenewedAsinAdmin(user: AuthUser): NextResponse | null {
  if (!hasRole(user, 'ADMIN')) {
    return NextResponse.json({ error: 'Forbidden: admin access required' }, { status: 403 })
  }
  return null
}

export function isRenewedAsinRequestsPath(pathname: string): boolean {
  return pathname === '/renewed-asin-requests' || pathname.startsWith('/renewed-asin-requests/')
    || pathname === '/api/renewed-asin-requests' || pathname.startsWith('/api/renewed-asin-requests/')
    || pathname === '/api/blank-upcs' || pathname.startsWith('/api/blank-upcs/')
}
