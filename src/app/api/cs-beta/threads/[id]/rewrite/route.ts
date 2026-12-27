/**
 * POST /api/cs-beta/threads/[id]/rewrite
 * Body: { instructions: string }
 * Admin / Marketplace CS only. Asks Maximus to rewrite the proposed response.
 * Signs the webhook Stripe-style with MAXIMUS_CS_BETA_REWRITE_WEBHOOK_SECRET.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import {
  CS_BETA_REWRITE_INSTRUCTIONS_MAX,
  isCsBetaRewritePending,
  readCsBetaRewriteWebhookConfig,
  triggerCsBetaRewriteWebhook,
} from '@/lib/cs-beta/rewrite'
import { csBetaShouldShowProposedResponse } from '@/lib/cs-beta/needs-reply'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  instructions: z.string().trim().min(1).max(CS_BETA_REWRITE_INSTRUCTIONS_MAX),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Please tell Maximus how to rewrite the response.', issues: parsed.error.issues }, { status: 400 })
  }

  const config = readCsBetaRewriteWebhookConfig()
  if (!config.ok) {
    return NextResponse.json({ ok: false, error: config.error }, { status: 503 })
  }

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      status: true,
      proposedResponse: true,
      rewriteStatus: true,
      rewriteRequestedAt: true,
      messages: { select: { direction: true, kind: true, receivedAt: true } },
      sendAttempts: { where: { status: 'SENT' }, select: { status: true, sentAt: true } },
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })
  if (thread.status === 'SENT') {
    return NextResponse.json({ error: 'This reply was already sent. Wait for a new buyer message before rewriting.' }, { status: 409 })
  }
  if (!csBetaShouldShowProposedResponse(thread)) {
    return NextResponse.json({ error: 'This thread has no unanswered buyer message. Wait for a new buyer message before rewriting.' }, { status: 409 })
  }
  if (!thread.proposedResponse?.trim()) {
    return NextResponse.json({ error: 'There is no proposed response to rewrite yet.' }, { status: 400 })
  }
  if (isCsBetaRewritePending(thread)) {
    return NextResponse.json({ error: 'Maximus is already rewriting this response.' }, { status: 409 })
  }

  const requestedBy = user.email || user.dbId
  const requestedAt = new Date()
  const instructions = parsed.data.instructions

  await prisma.csBetaThread.update({
    where: { id: thread.id },
    data: {
      rewriteStatus: 'PENDING',
      rewriteInstructions: instructions,
      rewriteRequestedAt: requestedAt,
      rewriteRequestedBy: requestedBy,
      rewriteError: null,
    },
  })

  try {
    const result = await triggerCsBetaRewriteWebhook({
      url: config.url,
      secret: config.secret,
      threadId: thread.id,
      instructions,
      currentProposedResponse: thread.proposedResponse,
      requestedBy,
      now: requestedAt,
    })
    if (!result.ok) {
      await prisma.csBetaThread.update({
        where: { id: thread.id },
        data: { rewriteStatus: 'FAILED', rewriteError: result.error },
      })
      return NextResponse.json({ ok: false, error: result.error }, { status: 502 })
    }
    return NextResponse.json({
      ok: true,
      rewriteStatus: 'PENDING',
      requestedAt: result.requestedAt,
    })
  } catch {
    const error = 'Could not trigger Maximus rewrite.'
    await prisma.csBetaThread.update({
      where: { id: thread.id },
      data: { rewriteStatus: 'FAILED', rewriteError: error },
    })
    return NextResponse.json({ ok: false, error }, { status: 502 })
  }
}
