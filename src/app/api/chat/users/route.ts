/**
 * GET /api/chat/users
 * Company roster for the chat widget: every other internal user with presence
 * (online if seen < 5 min), per-user unread count, last-message time, and whether
 * that user just sent me a NUDGE (Request Immediate Attention) I haven't seen.
 * Polled by the widget (~4s) so it doubles as the presence/unread/nudge feed.
 */
import { NextResponse } from 'next/server'
import { $Enums } from '@prisma/client'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, CHAT_ROLES, PRESENCE_WINDOW_MS } from '@/lib/chat'
import { isNoriChatUserEmail } from '@/lib/nori-chat'

const CHAT_ROLE_ENUM = CHAT_ROLES as $Enums.UserRole[]

export const dynamic = 'force-dynamic'

export async function GET() {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const users = await prisma.user.findMany({
    where: {
      id: { not: me.dbId },
      OR: [{ role: { in: CHAT_ROLE_ENUM } }, { secondaryRoles: { hasSome: CHAT_ROLE_ENUM } }],
    },
    select: { id: true, name: true, email: true, lastSeenAt: true },
    orderBy: { name: 'asc' },
  })

  // Unread messages TO me, grouped by sender. A pending NUDGE is an unread
  // NUDGE-kind message to me — the widget flips into alert mode on the sender.
  const unread = await prisma.chatMessage.groupBy({
    by: ['senderId', 'kind'],
    where: { readAt: null, sender: { id: { not: me.dbId } }, conversation: { OR: [{ user1Id: me.dbId }, { user2Id: me.dbId }] } },
    _count: { _all: true },
    _max: { createdAt: true },
  })

  const unreadBySender = new Map<string, number>()
  const nudgeBySender = new Map<string, string>() // senderId -> newest nudge time
  for (const g of unread) {
    unreadBySender.set(g.senderId, (unreadBySender.get(g.senderId) ?? 0) + g._count._all)
    if (g.kind === 'NUDGE' && g._max.createdAt) nudgeBySender.set(g.senderId, g._max.createdAt.toISOString())
  }

  const now = Date.now()
  const roster = users.map(u => ({
    id: u.id,
    name: u.name,
    email: u.email,
    online: isNoriChatUserEmail(u.email) || (!!u.lastSeenAt && now - u.lastSeenAt.getTime() < PRESENCE_WINDOW_MS),
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
    unread: unreadBySender.get(u.id) ?? 0,
    nudgeAt: nudgeBySender.get(u.id) ?? null,
  }))
  // Online first, then by name.
  roster.sort((a, b) => (a.online === b.online ? a.name.localeCompare(b.name) : a.online ? -1 : 1))

  // ── Group chats I'm a member of, with per-group unread (messages after my
  //    read watermark that I didn't send). ─────────────────────────────────────
  const myGroupParts = await prisma.chatParticipant.findMany({
    where: { userId: me.dbId, conversation: { isGroup: true } },
    select: {
      lastReadAt: true,
      conversation: {
        select: { id: true, title: true, lastMessageAt: true, participants: { select: { userId: true } } },
      },
    },
  })

  // Names for every group member (one query).
  const memberIds = Array.from(new Set(myGroupParts.flatMap(p => p.conversation.participants.map(x => x.userId))))
  const memberUsers = memberIds.length
    ? await prisma.user.findMany({ where: { id: { in: memberIds } }, select: { id: true, name: true } })
    : []
  const nameById = new Map(memberUsers.map(u => [u.id, u.name]))

  const groupUnreads = await Promise.all(myGroupParts.map(p =>
    prisma.chatMessage.count({
      where: {
        conversationId: p.conversation.id,
        senderId: { not: me.dbId },
        ...(p.lastReadAt ? { createdAt: { gt: p.lastReadAt } } : {}),
      },
    }),
  ))

  const groups = myGroupParts.map((p, i) => ({
    id: p.conversation.id,
    title: p.conversation.title ?? 'Group chat',
    members: p.conversation.participants.map(x => ({ id: x.userId, name: nameById.get(x.userId) ?? 'Member' })),
    lastMessageAt: p.conversation.lastMessageAt?.toISOString() ?? null,
    unread: groupUnreads[i],
  })).sort((a, b) => (a.lastMessageAt ?? '') < (b.lastMessageAt ?? '') ? 1 : -1)

  const totalUnread = roster.reduce((s, u) => s + u.unread, 0) + groups.reduce((s, g) => s + g.unread, 0)
  // ALL pending nudges (one per sender, newest first) — not just the first, so
  // simultaneous nudgers can't drop each other. `nudge` kept for back-compat.
  const nudges = roster
    .filter(u => u.nudgeAt)
    .map(u => ({ fromId: u.id, fromName: u.name, at: u.nudgeAt as string }))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
  return NextResponse.json({
    users: roster,
    groups,
    totalUnread,
    nudges,
    nudge: nudges[0] ?? null,
    me: { id: me.dbId, name: me.name },
  })
}
