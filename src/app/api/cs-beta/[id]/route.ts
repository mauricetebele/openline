/**
 * GET /api/cs-beta/[id] — thread detail, messages, drafts, feedback, order context.
 */
import { NextRequest, NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const detail = await loadCsBetaThreadDetail(params.id)
  if (!detail) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })
  return NextResponse.json(detail)
}
