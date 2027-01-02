/**
 * PATCH /api/renewed-asin-requests/[id]/case-message
 * Saves the editable Amazon case message draft. Locked after approval.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { CASE_MESSAGE_MAX_LENGTH } from '@/lib/renewed-asin-requests/case-message'
import { latestNoriJobForRequest, saveCaseMessageDraft, serializeRequest } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  caseMessageDraft: z.string().max(CASE_MESSAGE_MAX_LENGTH).nullable(),
})

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const saved = await saveCaseMessageDraft(params.id, parsed.data.caseMessageDraft, actorFromUser(auth.user))
  if (!saved.ok) {
    return NextResponse.json({ error: saved.error }, { status: saved.status })
  }
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ request: serializeRequest(saved.request), noriJob })
}
