/**
 * GET /api/maximus/cs-beta/threads?status=&needsDraft=1
 * Maximus lists threads. needsDraft=1 returns threads with no proposed response
 * or that were reset to NEEDS_REVIEW after a new buyer message.
 */
import { NextRequest, NextResponse } from 'next/server'
import type { CsBetaThreadStatus, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { serializeThreadListItem } from '@/lib/cs-beta/serialize'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const status = req.nextUrl.searchParams.get('status')
  const needsDraft = req.nextUrl.searchParams.get('needsDraft') === '1'
  const closedStatuses: CsBetaThreadStatus[] = ['SENT', 'NO_RESPONSE_NEEDED']
  const where: Prisma.CsBetaThreadWhereInput = {
    ...(status ? { status: status as CsBetaThreadStatus } : {}),
    ...(needsDraft ? {
      status: { notIn: closedStatuses },
      OR: [{ proposedResponse: null }, { status: 'NEEDS_REVIEW' }, { rewriteStatus: 'PENDING' }],
    } : {}),
  }

  const rows = await prisma.csBetaThread.findMany({
    where,
    orderBy: { lastMessageAt: 'desc' },
    include: {
      _count: { select: { messages: true } },
      messages: {
        where: { direction: 'INBOUND' },
        orderBy: { receivedAt: 'desc' },
        select: { bodyText: true, direction: true, receivedAt: true },
      },
    },
    take: 200,
  })
  return NextResponse.json({ threads: rows.map(serializeThreadListItem) })
}
