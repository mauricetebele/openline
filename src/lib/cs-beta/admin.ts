import { NextResponse } from 'next/server'
import { getAuthUser, type AuthUser } from '@/lib/get-auth-user'
import { hasRole } from '@/lib/auth-helpers'

// CS Beta is open to Admins and Marketplace CS agents (primary or secondary role).
export async function requireCsBetaAdmin(): Promise<AuthUser | NextResponse> {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasRole(user, 'ADMIN') && !hasRole(user, 'MARKETPLACE_CS')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return user
}

// CS Beta alerts (list, count, archive) are ADMIN-only. Marketplace CS agents
// can escalate a thread, but they cannot view or archive the resulting alerts.
export async function requireCsBetaAlertsAdmin(): Promise<AuthUser | NextResponse> {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasRole(user, 'ADMIN')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return user
}

export function isAuthUser(value: AuthUser | NextResponse): value is AuthUser {
  return !(value instanceof NextResponse) && 'dbId' in value
}
