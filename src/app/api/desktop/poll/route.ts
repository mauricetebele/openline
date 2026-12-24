/**
 * GET /api/desktop/poll   (Authorization: Bearer <desktop token>)
 * The desktop tray app polls this every few seconds. It:
 *  - heartbeats presence (so the sender sees the user "online" while the app runs,
 *    and the nudge route doesn't also email/push them — the app delivers instead),
 *  - returns pending (unread) NUDGEs addressed to the user + total unread count.
 * The app dedupes nudges locally by id; it does NOT mark them read, so the web
 * widget still clears them when the user actually opens the chat.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authDesktopToken } from '@/lib/desktop'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const auth = await authDesktopToken(req)
  if (!auth) return NextResponse.json({ error: 'Invalid or missing token' }, { status: 401 })

  const now = new Date()
  await prisma.desktopToken.update({ where: { id: auth.id }, data: { lastSeenAt: now } }).catch(() => {})
  await prisma.user.update({ where: { id: auth.userId }, data: { lastSeenAt: now } }).catch(() => {})

  const inbox = {
    readAt: null as null,
    sender: { id: { not: auth.userId } },
    conversation: { OR: [{ user1Id: auth.userId }, { user2Id: auth.userId }] },
  }

  const [nudges, unread] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { ...inbox, kind: 'NUDGE' },
      select: { id: true, createdAt: true, body: true, sender: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    prisma.chatMessage.count({ where: inbox }),
  ])

  return NextResponse.json({
    nudges: nudges.map(n => ({ id: n.id, at: n.createdAt.toISOString(), fromName: n.sender?.name ?? 'Someone', body: n.body ?? '' })),
    unread,
    appUrl: process.env.NEXT_PUBLIC_APP_URL || 'https://app.openline.us',
  })
}
