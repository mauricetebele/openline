/**
 * GET /api/cs-beta/alerts?archived=0|1
 * ADMIN only. Lists CS Beta escalation alerts. Defaults to unarchived.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAlertsAdmin } from '@/lib/cs-beta/admin'
import { serializeEscalation } from '@/lib/cs-beta/escalation'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await requireCsBetaAlertsAdmin()
  if (!isAuthUser(user)) return user

  const archived = req.nextUrl.searchParams.get('archived') === '1'
  const [rows, unarchivedCount, archivedCount] = await Promise.all([
    prisma.csBetaEscalation.findMany({
      where: archived ? { archivedAt: { not: null } } : { archivedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: {
        thread: {
          select: {
            amazonOrderId: true,
            buyerName: true,
            buyerAlias: true,
            subject: true,
            summary: true,
            status: true,
            isSample: true,
          },
        },
      },
    }),
    prisma.csBetaEscalation.count({ where: { archivedAt: null } }),
    prisma.csBetaEscalation.count({ where: { archivedAt: { not: null } } }),
  ])

  return NextResponse.json({
    alerts: rows.map(serializeEscalation),
    unarchivedCount,
    archivedCount,
  })
}
