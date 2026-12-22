/**
 * GET  /api/cs-beta/guidelines — proposed + approved guidelines
 * POST /api/cs-beta/guidelines — admin adds an approved guideline { body }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'

export const dynamic = 'force-dynamic'

export async function GET() {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const guidelines = await prisma.csBetaGuideline.findMany({ orderBy: { createdAt: 'desc' }, take: 200 })
  return NextResponse.json({ guidelines })
}

export async function POST(req: NextRequest) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const body = await req.json().catch(() => ({})) as { body?: string }
  const text = body.body?.trim()
  if (!text) return NextResponse.json({ error: 'body is required' }, { status: 400 })
  const guideline = await prisma.csBetaGuideline.create({
    data: {
      body: text,
      status: 'APPROVED',
      proposedBy: user.email,
      reviewedById: user.dbId,
      reviewedByName: user.name,
      reviewedAt: new Date(),
    },
  })
  return NextResponse.json({ ok: true, guideline })
}
