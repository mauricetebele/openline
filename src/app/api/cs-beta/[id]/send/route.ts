/**
 * POST /api/cs-beta/[id]/send — retry sending an approved reply after a failure.
 * Admin only. Never sends sample threads or an already-sent reply.
 */
import { NextRequest, NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { requireRespondAllowed } from '@/lib/cs-beta/takeover'
import { sendApprovedCsBetaReply } from '@/lib/cs-beta/send'

export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const lock = await requireRespondAllowed(params.id, user)
  if (lock) return lock
  const result = await sendApprovedCsBetaReply(params.id, user.email)
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error, status: 'SEND_FAILED' }, { status: result.status })
  return NextResponse.json({ ok: true, status: 'SENT', gmailMessageId: result.gmailMessageId })
}
