/**
 * POST /api/cs-beta/[id]/no-response-needed
 * Marks a CS Beta thread as NO_RESPONSE_NEEDED so it leaves Needs Review.
 * The Amazon Seller Central URL is returned for the UI to open in a new tab;
 * this endpoint does not call Amazon.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { loadCsBetaThreadDetail } from '@/lib/cs-beta/thread-detail'

export const dynamic = 'force-dynamic'

export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: { id: true, status: true },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  await prisma.csBetaThread.update({
    where: { id: thread.id },
    data: {
      status: 'NO_RESPONSE_NEEDED',
      rewriteStatus: null,
      rewriteInstructions: null,
      rewriteRequestedAt: null,
      rewriteRequestedBy: null,
      rewriteError: null,
    },
  })

  const detail = await loadCsBetaThreadDetail(thread.id)
  if (!detail) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  return NextResponse.json({
    ok: true,
    ...detail,
    amazonNoResponseNeededUrl: detail.thread.amazonNoResponseNeededUrl ?? null,
  })
}
