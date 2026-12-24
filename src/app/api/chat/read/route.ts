/**
 * POST /api/chat/read  { withUserId }
 * Mark every message that `withUserId` sent me (in our DM) as read — clears the
 * unread badge and acknowledges any pending NUDGE (exits alert mode).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, getOrCreateConversation } from '@/lib/chat'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { withUserId } = await req.json().catch(() => ({})) as { withUserId?: string }
  if (!withUserId) return NextResponse.json({ error: 'withUserId required' }, { status: 400 })

  const conversationId = await getOrCreateConversation(me.dbId, withUserId)
  const res = await prisma.chatMessage.updateMany({
    where: { conversationId, senderId: withUserId, readAt: null },
    data: { readAt: new Date() },
  })
  return NextResponse.json({ ok: true, marked: res.count })
}
