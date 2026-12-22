/**
 * GET  /api/maximus/cs-beta/guidelines — approved guidelines (+ proposed, for visibility)
 * POST /api/maximus/cs-beta/guidelines — Maximus proposes a guideline { body }
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr
  const guidelines = await prisma.csBetaGuideline.findMany({
    where: { status: { in: ['APPROVED', 'PROPOSED'] } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })
  return NextResponse.json({
    approved: guidelines.filter(g => g.status === 'APPROVED'),
    proposed: guidelines.filter(g => g.status === 'PROPOSED'),
  })
}

export async function POST(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr
  const body = await req.json().catch(() => ({})) as { body?: string }
  const text = body.body?.trim()
  if (!text) return NextResponse.json({ error: 'body is required' }, { status: 400 })
  const guideline = await prisma.csBetaGuideline.create({
    data: { body: text, status: 'PROPOSED', proposedBy: 'maximus' },
  })
  return NextResponse.json({ ok: true, guideline })
}
