/**
 * GET /api/admin/active-sessions  (ADMIN only)
 * Users with their latest activity (User.lastSeenAt, updated on each authed
 * request). Sessions are stateless JWTs with no server store, so this lists
 * users by most-recent activity rather than discrete sessions.
 */
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (user.role !== 'ADMIN') return NextResponse.json({ error: 'Admins only' }, { status: 403 })

  const users = await prisma.user.findMany({
    where: { lastSeenAt: { not: null } },
    orderBy: { lastSeenAt: 'desc' },
    select: { id: true, name: true, email: true, role: true, lastSeenAt: true },
  })
  return NextResponse.json({ users, now: new Date().toISOString() })
}
