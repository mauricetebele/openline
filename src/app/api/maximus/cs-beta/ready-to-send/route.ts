/**
 * GET /api/maximus/cs-beta/ready-to-send
 * Approved, non-sample responses waiting to be sent. sendEnabled tells Maximus
 * whether the app will actually transmit. Default is false.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { isCsBetaSendEnabled } from '@/lib/cs-beta/send-gate'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const threads = await prisma.csBetaThread.findMany({
    where: { status: 'APPROVED', isSample: false, approvedResponse: { not: null } },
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

  return NextResponse.json({
    sendEnabled: isCsBetaSendEnabled(),
    threads: threads.map(t => ({
      ...t,
      lastInbound: t.messages[0] ?? null,
      messages: undefined,
    })),
  })
}
