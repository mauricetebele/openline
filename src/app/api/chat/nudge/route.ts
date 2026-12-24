/**
 * POST /api/chat/nudge  { toUserId }
 * "Request Immediate Attention" — posts a NUDGE-kind message. The target's chat
 * widget detects the unread NUDGE on its next poll and flips into alert mode
 * (an aggressive, hard-to-miss on-screen alarm) until they open the thread.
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

  const { toUserId } = await req.json().catch(() => ({})) as { toUserId?: string }
  if (!toUserId) return NextResponse.json({ error: 'toUserId required' }, { status: 400 })
  if (toUserId === me.dbId) return NextResponse.json({ error: 'Cannot nudge yourself' }, { status: 400 })

  const target = await prisma.user.findUnique({ where: { id: toUserId }, select: { id: true } })
  if (!target) return NextResponse.json({ error: 'Recipient not found' }, { status: 404 })

  const conversationId = await getOrCreateConversation(me.dbId, toUserId)
  const msg = await prisma.chatMessage.create({
    data: { conversationId, senderId: me.dbId, kind: 'NUDGE', body: `🚨 ${me.name} is requesting your immediate attention.` },
  })
  await prisma.chatConversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } })
  return NextResponse.json({ ok: true, id: msg.id })
}
