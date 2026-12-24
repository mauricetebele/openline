/**
 * GET /api/cs-beta/alerts/unarchived-count
 * ADMIN only. Returns { count } of unarchived CS Beta escalation alerts.
 */
import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAlertsAdmin } from '@/lib/cs-beta/admin'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await requireCsBetaAlertsAdmin()
  if (!isAuthUser(user)) return user

  const count = await prisma.csBetaEscalation.count({ where: { archivedAt: null } })
  return NextResponse.json({ count })
}
