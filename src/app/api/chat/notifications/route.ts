/**
 * GET /api/chat/notifications?since=<iso>
 * New incoming messages (to me, from someone else) across all my conversations
 * since the given time — used by the desktop app to pop toast notifications
 * while its window is closed/in the tray. Returns a fresh `now` cursor.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat } from '@/lib/chat'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const now = new Date()
  const sinceRaw = req.nextUrl.searchParams.get('since')
  const since = sinceRaw ? new Date(sinceRaw) : new Date(now.getTime() - 60_000)
  if (isNaN(since.getTime())) return NextResponse.json({ now: now.toISOString(), messages: [] })

  // My conversation ids: DMs I'm in + groups I'm a participant of.
  const [dms, groups] = await Promise.all([
    prisma.chatConversation.findMany({ where: { OR: [{ user1Id: me.dbId }, { user2Id: me.dbId }] }, select: { id: true } }),
    prisma.chatParticipant.findMany({ where: { userId: me.dbId }, select: { conversationId: true } }),
  ])
  const convIds = Array.from(new Set([...dms.map(d => d.id), ...groups.map(g => g.conversationId)]))
  if (convIds.length === 0) return NextResponse.json({ now: now.toISOString(), messages: [] })

  const rows = await prisma.chatMessage.findMany({
    where: {
      conversationId: { in: convIds },
      createdAt: { gt: since },
      senderId: { not: me.dbId },
      deletedAt: null,
      kind: 'MESSAGE',
    },
    orderBy: { createdAt: 'asc' },
    take: 25,
    select: { id: true, conversationId: true, body: true, fileName: true, createdAt: true, sender: { select: { name: true } } },
  })

  return NextResponse.json({
    now: now.toISOString(),
    messages: rows.map(m => ({
      id: m.id,
      conversationId: m.conversationId,
      senderName: m.sender?.name ?? 'Someone',
      preview: (m.body ?? (m.fileName ? `📎 ${m.fileName}` : '')).slice(0, 160),
      createdAt: m.createdAt.toISOString(),
    })),
  })
}
