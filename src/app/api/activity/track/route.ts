/**
 * POST /api/activity/track  { path, label?, surface? }
 * Records one page/screen view for the signed-in user (web or mobile) into the
 * User Activity log. Fire-and-forget from the client; this never errors the
 * caller and dedupes rapid repeats of the same path (re-renders, double effects).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const DEDUPE_MS = 10_000

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return new NextResponse(null, { status: 204 })

  let body: { path?: string; label?: string; surface?: string } = {}
  try { body = await req.json() } catch { /* */ }
  const path = (body.path || '').slice(0, 300)
  if (!path) return new NextResponse(null, { status: 204 })

  try {
    const last = await prisma.activityLog.findFirst({
      where: { userId: user.dbId },
      orderBy: { createdAt: 'desc' },
      select: { path: true, createdAt: true },
    })
    if (last && last.path === path && Date.now() - last.createdAt.getTime() < DEDUPE_MS) {
      return new NextResponse(null, { status: 204 })
    }
    const ipHeader = req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || ''
    await prisma.activityLog.create({
      data: {
        userId: user.dbId,
        userLabel: user.name || user.email || user.dbId,
        role: user.role,
        path,
        label: body.label?.slice(0, 200) || null,
        surface: body.surface === 'mobile' ? 'mobile' : 'web',
        ip: ipHeader.split(',')[0].trim() || null,
        userAgent: req.headers.get('user-agent')?.slice(0, 300) || null,
      },
    })
  } catch { /* activity logging must never break navigation */ }
  return new NextResponse(null, { status: 204 })
}
