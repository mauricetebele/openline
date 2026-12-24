/**
 * GET /api/cs-beta — admin list of CS Beta threads + stats strip.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { serializeThreadListItem } from '@/lib/cs-beta/serialize'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const status = req.nextUrl.searchParams.get('status')
  const where = status && status !== 'ALL' ? { status: status as 'NEEDS_REVIEW' | 'APPROVED' | 'SENT' | 'REJECTED' | 'SEND_FAILED' } : {}

  const [rows, grouped, feedback, drafts, mailbox] = await Promise.all([
    prisma.csBetaThread.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      include: {
        _count: { select: { messages: true } },
        escalations: { where: { archivedAt: null }, select: { id: true }, take: 1 },
      },
      take: 500,
    }),
    prisma.csBetaThread.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.csBetaFeedback.findMany({ select: { decision: true } }),
    prisma.csBetaDraft.findMany({ select: { confidence: true } }),
    getCsBetaMailboxStatus(),
  ])

  const counts: Record<string, number> = { ALL: 0, NEEDS_REVIEW: 0, APPROVED: 0, SENT: 0, REJECTED: 0, SEND_FAILED: 0 }
  for (const g of grouped) {
    counts[g.status] = g._count._all
    counts.ALL += g._count._all
  }

  const reviewed = feedback.length
  const asIs = feedback.filter(f => f.decision === 'APPROVE_AS_IS').length
  const avgConfidence = drafts.length
    ? Math.round(drafts.reduce((s, d) => s + d.confidence, 0) / drafts.length)
    : null

  return NextResponse.json({
    threads: rows.map(serializeThreadListItem),
    counts,
    stats: {
      reviewed,
      approvalAsIsRate: reviewed ? Math.round((asIs / reviewed) * 100) : null,
      averageConfidence: avgConfidence,
    },
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
  })
}
