/**
 * POST /api/desktop/pair  { label? }
 * Mint a pairing token for the logged-in internal user to paste into the Open Line
 * desktop tray app. Session-authenticated (browser) — the desktop app itself uses
 * the returned token as a Bearer credential for /api/desktop/poll.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat } from '@/lib/chat'
import { generateDesktopToken } from '@/lib/desktop'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { label } = (await req.json().catch(() => ({}))) as { label?: string }
  const token = generateDesktopToken()
  await prisma.desktopToken.create({ data: { token, userId: me.dbId, label: label?.slice(0, 80) || null } })
  return NextResponse.json({ token, appUrl: process.env.NEXT_PUBLIC_APP_URL || 'https://app.openline.us' })
}
