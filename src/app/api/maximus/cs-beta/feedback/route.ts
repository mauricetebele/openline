/**
 * GET /api/maximus/cs-beta/feedback?since=
 * Feedback history Maximus can learn from.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const since = req.nextUrl.searchParams.get('since')
  const sinceDate = since ? new Date(since) : null
  const feedback = await prisma.csBetaFeedback.findMany({
    where: sinceDate && !Number.isNaN(sinceDate.getTime()) ? { createdAt: { gt: sinceDate } } : {},
    orderBy: { createdAt: 'asc' },
    take: 500,
    include: {
      thread: {
        select: {
          id: true, amazonOrderId: true, buyerAlias: true, summary: true,
          proposedResponse: true, confidence: true, isSample: true,
        },
      },
    },
  })
  return NextResponse.json({ feedback })
}
