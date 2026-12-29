/**
 * POST /api/cs-beta/[id]/send-message
 * Send an extra outbound follow-up on an existing thread, even when there is
 * no unanswered buyer message. Does not change draft / approval state.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { requireRespondAllowed } from '@/lib/cs-beta/takeover'
import { parseFollowUpAttachments, sendCsBetaFollowUp } from '@/lib/cs-beta/follow-up'
import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  body: z.string().trim().min(1).max(8000),
  attachments: z.array(z.object({
    url: z.string().nullable().optional(),
    filename: z.string().optional(),
    contentType: z.string().optional(),
    size: z.number().optional(),
  })).optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const lock = await requireRespondAllowed(params.id, user)
  if (lock) return lock

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const result = await sendCsBetaFollowUp({
    threadId: params.id,
    body: parsed.data.body,
    attachments: parseFollowUpAttachments(parsed.data.attachments ?? []),
    reportedBy: user.email,
  })
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status })
  }

  const detail = await loadCsBetaThreadDetail(params.id)
  return NextResponse.json({
    ok: true,
    gmailMessageId: result.gmailMessageId,
    ...(detail ?? {}),
  })
}
