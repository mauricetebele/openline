/**
 * POST  /api/chat/groups        { title, memberIds[] }  → create a group chat
 * PATCH /api/chat/groups        { conversationId, addMemberIds[] } → add members
 * Group chats are internal-only; members must be chat users (ADMIN / EMPLOYEE).
 */
import { NextRequest, NextResponse } from 'next/server'
import { $Enums } from '@prisma/client'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, CHAT_ROLES, createGroupConversation } from '@/lib/chat'

const CHAT_ROLE_ENUM = CHAT_ROLES as $Enums.UserRole[]
export const dynamic = 'force-dynamic'

/** Keep only ids that belong to real internal chat users. */
async function validChatUserIds(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const users = await prisma.user.findMany({
    where: {
      id: { in: ids },
      OR: [{ role: { in: CHAT_ROLE_ENUM } }, { secondaryRoles: { hasSome: CHAT_ROLE_ENUM } }],
    },
    select: { id: true },
  })
  return users.map(u => u.id)
}

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { title, memberIds } = (await req.json().catch(() => ({}))) as { title?: string; memberIds?: string[] }
  const members = (await validChatUserIds((memberIds ?? []).filter(id => id && id !== me.dbId)))
  if (members.length < 1) return NextResponse.json({ error: 'Pick at least one other member' }, { status: 400 })

  const conversationId = await createGroupConversation(me.dbId, (title ?? '').trim() || 'Group chat', members)
  return NextResponse.json({ conversationId })
}

export async function PATCH(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { conversationId, addMemberIds } = (await req.json().catch(() => ({}))) as { conversationId?: string; addMemberIds?: string[] }
  if (!conversationId) return NextResponse.json({ error: 'conversationId required' }, { status: 400 })

  const convo = await prisma.chatConversation.findUnique({
    where: { id: conversationId },
    select: { isGroup: true, participants: { where: { userId: me.dbId }, select: { id: true } } },
  })
  if (!convo || !convo.isGroup) return NextResponse.json({ error: 'Group not found' }, { status: 404 })
  if (convo.participants.length === 0) return NextResponse.json({ error: 'Not a member' }, { status: 403 })

  const toAdd = await validChatUserIds((addMemberIds ?? []).filter(Boolean))
  if (toAdd.length) {
    await prisma.$transaction(toAdd.map(userId =>
      prisma.chatParticipant.upsert({
        where: { conversationId_userId: { conversationId, userId } },
        update: {},
        create: { conversationId, userId },
      }),
    ))
  }
  return NextResponse.json({ ok: true, added: toAdd.length })
}
