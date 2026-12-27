/**
 * POST /api/maximus/cs-beta/threads/[id]/send-result
 * Maximus reports that an approved reply was sent or failed.
 * Body: { status: 'SENT' | 'FAILED', sentAt?, error?, gmailMessageId? }
 * Does not send email. Sample threads cannot be marked sent.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  status: z.enum(['SENT', 'FAILED']),
  sentAt: z.string().optional(),
  error: z.string().max(4000).optional(),
  gmailMessageId: z.string().optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const thread = await prisma.csBetaThread.findUnique({ where: { id: params.id } })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })
  if (thread.isSample) {
    return NextResponse.json({ error: 'Sample threads cannot be marked sent' }, { status: 409 })
  }
  if (thread.status !== 'APPROVED' && thread.status !== 'SEND_FAILED') {
    return NextResponse.json({ error: `Thread status is ${thread.status}; only approved responses can be reported as sent` }, { status: 409 })
  }

  const sentAt = parsed.data.sentAt ? new Date(parsed.data.sentAt) : new Date()
  if (Number.isNaN(sentAt.getTime())) {
    return NextResponse.json({ error: 'sentAt must be an ISO timestamp' }, { status: 400 })
  }

  const nextStatus = parsed.data.status === 'SENT' ? 'SENT' : 'SEND_FAILED'
  await prisma.$transaction([
    prisma.csBetaSendAttempt.create({
      data: {
        threadId: thread.id,
        status: parsed.data.status,
        error: parsed.data.error ?? null,
        gmailMessageId: parsed.data.gmailMessageId ?? null,
        reportedBy: 'maximus',
        sentAt,
      },
    }),
    prisma.csBetaThread.update({
      where: { id: thread.id },
      data: nextStatus === 'SENT'
        ? {
            status: nextStatus,
            rewriteStatus: null,
            rewriteInstructions: null,
            rewriteRequestedAt: null,
            rewriteRequestedBy: null,
            rewriteError: null,
          }
        : { status: nextStatus },
    }),
    ...(parsed.data.status === 'SENT' && thread.approvedResponse
      ? [prisma.csBetaMessage.create({
          data: {
            threadId: thread.id,
            gmailMessageId: parsed.data.gmailMessageId || `reported-sent-${thread.id}-${sentAt.getTime()}`,
            gmailThreadId: thread.gmailThreadId,
            direction: 'OUTBOUND',
            sender: 'maximus',
            replyTo: thread.replyToAddress,
            subject: thread.subject,
            bodyText: thread.approvedResponse,
            receivedAt: sentAt,
          },
        })]
      : []),
  ])

  return NextResponse.json({ ok: true, status: nextStatus })
}
