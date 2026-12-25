/**
 * POST /api/chat/read  { withUserId }  — mark a DM read
 *                       { conversationId } — mark a group read
 * DM: marks every message the other user sent me as read (clears the unread
 * badge, acks any pending NUDGE → exits alert mode). Group: advances my
 * participant read watermark so the group's unread count clears.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, getOrCreateConversation, getAccessibleConversation } from '@/lib/chat'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { withUserId, conversationId } = await req.json().catch(() => ({})) as { withUserId?: string; conversationId?: string }

  if (conversationId) {
    const acc = await getAccessibleConversation(me.dbId, conversationId)
    if (!acc) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    if (acc.isGroup) {
      await prisma.chatParticipant.updateMany({
        where: { conversationId: acc.id, userId: me.dbId },
        data: { lastReadAt: new Date() },
      })
      return NextResponse.json({ ok: true })
    }
    // Fall through for a DM addressed by conversationId: mark others' messages read.
    const res = await prisma.chatMessage.updateMany({
      where: { conversationId: acc.id, senderId: { not: me.dbId }, readAt: null },
      data: { readAt: new Date() },
    })
    return NextResponse.json({ ok: true, marked: res.count })
  }

  if (!withUserId) return NextResponse.json({ error: 'withUserId or conversationId required' }, { status: 400 })
  const dmId = await getOrCreateConversation(me.dbId, withUserId)
  const res = await prisma.chatMessage.updateMany({
    where: { conversationId: dmId, senderId: withUserId, readAt: null },
    data: { readAt: new Date() },
  })
  return NextResponse.json({ ok: true, marked: res.count })
}
