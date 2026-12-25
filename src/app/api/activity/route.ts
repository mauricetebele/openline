/**
 * GET /api/activity  (ADMIN only)
 * Paginated User Activity feed for the admin monitor, with filters:
 *   userId, surface, q (path/label/user search), startDate, endDate, page, pageSize
 * Also returns a per-user facet (for the filter dropdown: label, total views,
 * last active) and the count of users active in the last 5 minutes.
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { hasRole } from '@/lib/auth-helpers'

export const dynamic = 'force-dynamic'

const ONLINE_MS = 5 * 60_000

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!hasRole(user, 'ADMIN')) return NextResponse.json({ error: 'Admins only' }, { status: 403 })

  const sp = req.nextUrl.searchParams
  const page = Math.max(1, Number(sp.get('page') ?? '1'))
  const pageSize = Math.min(200, Math.max(1, Number(sp.get('pageSize') ?? '100')))
  const skip = (page - 1) * pageSize

  const where: Prisma.ActivityLogWhereInput = {}
  const userId = sp.get('userId')
  if (userId) where.userId = userId
  const surface = sp.get('surface')
  if (surface === 'web' || surface === 'mobile') where.surface = surface
  const q = sp.get('q')?.trim()
  if (q) {
    where.OR = [
      { path: { contains: q, mode: 'insensitive' } },
      { label: { contains: q, mode: 'insensitive' } },
      { userLabel: { contains: q, mode: 'insensitive' } },
    ]
  }
  const startDate = sp.get('startDate')
  const endDate = sp.get('endDate')
  if (startDate || endDate) {
    where.createdAt = {}
    if (startDate) where.createdAt.gte = new Date(startDate)
    if (endDate) where.createdAt.lte = new Date(endDate)
  }

  const onlineSince = new Date(Date.now() - ONLINE_MS)
  const [total, rows, facet, onlineRows] = await Promise.all([
    prisma.activityLog.count({ where }),
    prisma.activityLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: pageSize }),
    // Per-user rollup across ALL activity (not the filtered set) for the dropdown.
    prisma.activityLog.groupBy({
      by: ['userId', 'userLabel'],
      _count: { _all: true },
      _max: { createdAt: true },
      orderBy: { _max: { createdAt: 'desc' } },
      take: 200,
    }),
    prisma.activityLog.findMany({
      where: { createdAt: { gte: onlineSince } },
      distinct: ['userId'],
      select: { userId: true },
    }),
  ])

  // Collapse facet to one entry per user (newest label wins; sum counts).
  const byUser = new Map<string, { userId: string; userLabel: string; views: number; lastActive: string }>()
  for (const g of facet) {
    const existing = byUser.get(g.userId)
    const last = g._max.createdAt?.toISOString() ?? ''
    if (!existing) byUser.set(g.userId, { userId: g.userId, userLabel: g.userLabel, views: g._count._all, lastActive: last })
    else { existing.views += g._count._all; if (last > existing.lastActive) { existing.lastActive = last; existing.userLabel = g.userLabel } }
  }
  const users = Array.from(byUser.values()).sort((a, b) => (a.lastActive < b.lastActive ? 1 : -1))

  return NextResponse.json({
    data: rows.map(r => ({
      id: r.id, userId: r.userId, userLabel: r.userLabel, role: r.role,
      path: r.path, label: r.label, surface: r.surface, ip: r.ip,
      createdAt: r.createdAt.toISOString(),
    })),
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
    users,
    onlineCount: onlineRows.length,
  })
}
