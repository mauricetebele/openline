import { NextResponse } from 'next/server'
import { getAuthUser, type AuthUser } from '@/lib/get-auth-user'
import { requireRenewedAsinAdmin } from './access'
import type { RenewedAsinActor } from './types'

export async function requireRenewedAsinUser(): Promise<{ user: AuthUser } | { error: NextResponse }> {
  const user = await getAuthUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const adminErr = requireRenewedAsinAdmin(user)
  if (adminErr) return { error: adminErr }
  return { user }
}

export function actorFromUser(user: AuthUser): RenewedAsinActor {
  return { type: 'user', id: user.dbId, label: user.name || user.email }
}
