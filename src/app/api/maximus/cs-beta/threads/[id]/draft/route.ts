/**
 * POST /api/maximus/cs-beta/threads/[id]/draft
 * Maximus posts or revises the summary, proposed response, confidence, and reason.
 * Optional proposedResponseLanguage / proposedResponseEnglish support a read-only
 * English preview. The buyer still receives proposedResponse in its written language.
 * A new draft after rejection or a new buyer message puts the thread back in NEEDS_REVIEW.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import {
  detectCsBetaLanguage,
  isEnglishLanguageLabel,
  languageDisplayName,
  normalizeLanguageLabel,
} from '@/lib/cs-beta/language'
import { csBetaShouldShowProposedResponse } from '@/lib/cs-beta/needs-reply'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  summary: z.string().trim().min(1).max(4000),
  proposedResponse: z.string().trim().min(1).max(8000),
  confidence: z.number().int().min(0).max(100),
  confidenceReason: z.string().trim().max(2000).optional().nullable(),
  proposedResponseLanguage: z.string().trim().max(64).optional().nullable(),
  proposedResponseEnglish: z.string().trim().max(8000).optional().nullable(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const parsed = bodySchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      status: true,
      messages: { select: { direction: true, kind: true, receivedAt: true } },
      sendAttempts: { where: { status: 'SENT' }, select: { status: true, sentAt: true } },
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })
  if (thread.status === 'SENT') {
    return NextResponse.json({ error: 'This thread is already marked sent. Wait for a new buyer message before drafting again.' }, { status: 409 })
  }
  if (!csBetaShouldShowProposedResponse(thread)) {
    return NextResponse.json({ error: 'This thread has no unanswered buyer message. Wait for a new buyer message before drafting again.' }, { status: 409 })
  }

  const d = parsed.data
  const detected = detectCsBetaLanguage(d.proposedResponse)
  const labeled = normalizeLanguageLabel(d.proposedResponseLanguage)
  const proposedResponseLanguage = labeled
    ? languageDisplayName(labeled, labeled)
    : detected.name
  const englishRaw = normalizeLanguageLabel(d.proposedResponseEnglish)
  const proposedResponseEnglish = isEnglishLanguageLabel(proposedResponseLanguage)
    ? null
    : englishRaw

  const [draft] = await prisma.$transaction([
    prisma.csBetaDraft.create({
      data: {
        threadId: thread.id,
        summary: d.summary,
        proposedResponse: d.proposedResponse,
        confidence: d.confidence,
        confidenceReason: d.confidenceReason ?? null,
      },
    }),
    prisma.csBetaThread.update({
      where: { id: thread.id },
      data: {
        summary: d.summary,
        proposedResponse: d.proposedResponse,
        proposedResponseLanguage,
        proposedResponseEnglish,
        confidence: d.confidence,
        confidenceReason: d.confidenceReason ?? null,
        status: 'NEEDS_REVIEW',
        approvedResponse: null,
        rewriteStatus: null,
        rewriteError: null,
      },
    }),
  ])

  return NextResponse.json({ ok: true, draft })
}
