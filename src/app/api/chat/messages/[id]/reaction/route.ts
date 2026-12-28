/**
 * POST /api/chat/messages/[id]/reaction  { emoji: '👍' | '👎' }
 * Toggle a thumbs-up / thumbs-down on a chat message the caller can see.
 * Same emoji again removes it; the opposite emoji replaces it.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, getAccessibleConversation } from '@/lib/chat'
import { isChatReactionEmoji, summarizeChatReactions } from '@/lib/chat-reactions'

export const dynamic = 'force-dynamic'

async function loadReactionSummary(messageId: string, meId: string) {
  const rows = await prisma.chatMessageReaction.findMany({
    where: { messageId },
    include: { user: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return summarizeChatReactions(rows, meId)
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json().catch(() => ({})) as { emoji?: unknown }
  if (!isChatReactionEmoji(body.emoji)) {
    return NextResponse.json({ error: 'emoji must be 👍 or 👎' }, { status: 400 })
  }
  const emoji = body.emoji

  const msg = await prisma.chatMessage.findUnique({
    where: { id: params.id },
    select: { id: true, conversationId: true },
  })
  if (!msg) return NextResponse.json({ error: 'Message not found' }, { status: 404 })

  const acc = await getAccessibleConversation(me.dbId, msg.conversationId)
  if (!acc) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })

  const existing = await prisma.chatMessageReaction.findUnique({
    where: { messageId_userId: { messageId: msg.id, userId: me.dbId } },
  })

  if (existing?.emoji === emoji) {
    await prisma.chatMessageReaction.delete({ where: { id: existing.id } })
  } else if (existing) {
    await prisma.chatMessageReaction.update({
      where: { id: existing.id },
      data: { emoji },
    })
  } else {
    await prisma.chatMessageReaction.create({
      data: { messageId: msg.id, userId: me.dbId, emoji },
    })
  }

  const reactions = await loadReactionSummary(msg.id, me.dbId)
  return NextResponse.json({ reactions })
}
