/**
 * POST /api/maximus/cs-beta/threads/[id]/send
 * App-side send of an admin-approved reply via the connected mailbox.
 * Refuses unless CS_BETA_SEND_ENABLED=true. Never sends sample threads.
 */
import { NextRequest, NextResponse } from 'next/server'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import { sendApprovedCsBetaReply } from '@/lib/cs-beta/send'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr
  const result = await sendApprovedCsBetaReply(params.id, 'maximus')
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, gmailMessageId: result.gmailMessageId })
}
