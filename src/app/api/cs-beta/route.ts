/**
 * GET /api/cs-beta — admin list of CS Beta threads + stats strip.
 * Optional `q` searches buyer name, order number, subject, summary, email,
 * message text, and related tracking across the full thread set (not just the
 * latest 500 rows).
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { serializeThreadListItem } from '@/lib/cs-beta/serialize'
import { getActiveTakeoverLabels, normalizeAlias } from '@/lib/cs-beta/takeover'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'
import {
  CS_BETA_THREAD_LIST_TAKE,
  normalizeCsBetaSearchQuery,
  resolveCsBetaThreadSearchWhere,
} from '@/lib/cs-beta/search'

export const dynamic = 'force-dynamic'

const STATUSES = ['NEEDS_REVIEW', 'APPROVED', 'SENT', 'REJECTED', 'SEND_FAILED', 'NO_RESPONSE_NEEDED'] as const
type ThreadStatus = typeof STATUSES[number]

function parseStatusFilter(raw: string | null): ThreadStatus | null {
  if (!raw || raw === 'ALL') return null
  return (STATUSES as readonly string[]).includes(raw) ? raw as ThreadStatus : null
}

export async function GET(req: NextRequest) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const status = parseStatusFilter(req.nextUrl.searchParams.get('status'))
  const q = normalizeCsBetaSearchQuery(req.nextUrl.searchParams.get('q'))
  const statusWhere = status ? { status } : {}
  const where = await resolveCsBetaThreadSearchWhere(prisma, q, statusWhere)

  const [rows, grouped, feedback, drafts, mailbox] = await Promise.all([
    prisma.csBetaThread.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      include: {
        _count: { select: { messages: true } },
        escalations: { where: { archivedAt: null }, select: { id: true }, take: 1 },
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { receivedAt: 'desc' },
          select: { bodyText: true, direction: true, receivedAt: true },
        },
      },
      take: CS_BETA_THREAD_LIST_TAKE,
    }),
    prisma.csBetaThread.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.csBetaFeedback.findMany({ select: { decision: true } }),
    prisma.csBetaDraft.findMany({ select: { confidence: true } }),
    getCsBetaMailboxStatus(),
  ])

  const counts: Record<string, number> = { ALL: 0, NEEDS_REVIEW: 0, APPROVED: 0, SENT: 0, REJECTED: 0, SEND_FAILED: 0, NO_RESPONSE_NEEDED: 0 }
  for (const g of grouped) {
    counts[g.status] = g._count._all
    counts.ALL += g._count._all
  }

  const reviewed = feedback.length
  const asIs = feedback.filter(f => f.decision === 'APPROVE_AS_IS').length
  const avgConfidence = drafts.length
    ? Math.round(drafts.reduce((s, d) => s + d.confidence, 0) / drafts.length)
    : null

  // Flag threads whose buyer is under an active admin takeover.
  const takeoverLabels = await getActiveTakeoverLabels(rows.map(r => r.buyerAlias))

  return NextResponse.json({
    threads: rows.map(r => {
      const label = takeoverLabels.get(normalizeAlias(r.buyerAlias))
      return serializeThreadListItem({ ...r, adminOnly: label !== undefined, takenOverByLabel: label ?? null })
    }),
    counts,
    stats: {
      reviewed,
      approvalAsIsRate: reviewed ? Math.round((asIs / reviewed) * 100) : null,
      averageConfidence: avgConfidence,
    },
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
    query: q || null,
  })
}
