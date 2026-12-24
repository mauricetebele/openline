/**
 * POST /api/cs-beta/threads/[id]/translate
 * Body (optional): { text?: string }
 * Returns a read-only English preview of the proposed response (or edited text).
 * Caches proposedResponseEnglish when translating the saved proposed response.
 * Never overwrites proposedResponse or approvedResponse.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import {
  detectCsBetaLanguage,
  languageDisplayName,
  normalizeLanguageLabel,
  resolveCsBetaResponseLanguage,
} from '@/lib/cs-beta/language'
import { translateCsBetaTextToEnglish } from '@/lib/cs-beta/translate'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  text: z.string().trim().min(1).max(8000).optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      proposedResponse: true,
      proposedResponseLanguage: true,
      proposedResponseEnglish: true,
    },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  const source = (parsed.data.text ?? thread.proposedResponse ?? '').trim()
  if (!source) {
    return NextResponse.json({ error: 'There is no proposed response to translate.' }, { status: 400 })
  }

  const translatingSavedDraft = source === (thread.proposedResponse ?? '').trim()
  const detected = detectCsBetaLanguage(source)
  if (detected.isEnglish && resolveCsBetaResponseLanguage({
    proposedResponse: source,
    proposedResponseLanguage: translatingSavedDraft ? thread.proposedResponseLanguage : null,
  }).isEnglish) {
    return NextResponse.json({
      ok: true,
      english: source,
      language: 'English',
      cached: true,
      proposedResponse: thread.proposedResponse,
      proposedResponseLanguage: thread.proposedResponseLanguage,
      proposedResponseEnglish: thread.proposedResponseEnglish,
    })
  }

  const cachedEnglish = thread.proposedResponseEnglish?.trim() || null
  if (translatingSavedDraft && cachedEnglish) {
    const language = resolveCsBetaResponseLanguage(thread)
    return NextResponse.json({
      ok: true,
      english: cachedEnglish,
      language: language.name,
      cached: true,
      proposedResponse: thread.proposedResponse,
      proposedResponseLanguage: thread.proposedResponseLanguage,
      proposedResponseEnglish: cachedEnglish,
    })
  }

  try {
    const translated = await translateCsBetaTextToEnglish(source)
    const language = languageDisplayName(
      normalizeLanguageLabel(thread.proposedResponseLanguage) ?? translated.language ?? detected.name,
      detected.name,
    )

    if (translatingSavedDraft) {
      await prisma.csBetaThread.update({
        where: { id: thread.id },
        data: {
          proposedResponseEnglish: translated.english,
          proposedResponseLanguage: thread.proposedResponseLanguage ?? language,
        },
      })
    }

    return NextResponse.json({
      ok: true,
      english: translated.english,
      language,
      cached: false,
      proposedResponse: thread.proposedResponse,
      proposedResponseLanguage: translatingSavedDraft
        ? (thread.proposedResponseLanguage ?? language)
        : thread.proposedResponseLanguage,
      proposedResponseEnglish: translatingSavedDraft ? translated.english : thread.proposedResponseEnglish,
    })
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Could not translate this response.'
    return NextResponse.json({ error }, { status: 502 })
  }
}
