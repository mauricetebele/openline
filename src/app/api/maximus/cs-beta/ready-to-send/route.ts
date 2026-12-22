/**
 * GET /api/maximus/cs-beta/ready-to-send
 * Approved, non-sample responses that have not been sent yet. Approval normally
 * sends immediately; this list is for retries after a send failure.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { getCsBetaMailboxStatus } from '@/lib/cs-beta/mailbox'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const threads = await prisma.csBetaThread.findMany({
    where: { status: { in: ['APPROVED', 'SEND_FAILED'] }, isSample: false, approvedResponse: { not: null } },
    orderBy: { updatedAt: 'asc' },
    select: {
      id: true, amazonOrderId: true, buyerAlias: true, replyToAddress: true,
      subject: true, gmailThreadId: true, approvedResponse: true, updatedAt: true,
      messages: {
        where: { direction: 'INBOUND' },
        orderBy: { receivedAt: 'desc' },
        take: 1,
        select: { gmailMessageId: true, rfcMessageId: true, subject: true },
      },
    },
  })

  const mailbox = await getCsBetaMailboxStatus()
  return NextResponse.json({
    mailbox: { address: mailbox.mailbox, connected: mailbox.connected, reason: mailbox.reason },
    threads: threads.map(t => ({
      ...t,
      lastInbound: t.messages[0] ?? null,
      messages: undefined,
    })),
  })
}
