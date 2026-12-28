/**
 * Internal company chat — shared helpers.
 *
 * 1:1 direct messages between internal users (ADMIN / EMPLOYEE). Conversations
 * are keyed by the unordered pair of user ids, normalized so (a,b) and (b,a) map
 * to the same ChatConversation row (schema has @@unique([user1Id, user2Id])).
 */
import { prisma } from '@/lib/prisma'
import type { AuthUser } from '@/lib/get-auth-user'

export const CHAT_ROLES = ['ADMIN', 'EMPLOYEE']

/** Internal users who may use company chat (primary or secondary role). */
export function canChat(user: Pick<AuthUser, 'role' | 'secondaryRoles'>): boolean {
  return CHAT_ROLES.includes(user.role) || (user.secondaryRoles ?? []).some(r => CHAT_ROLES.includes(r))
}

/** Online if seen within the last 5 minutes. */
export const PRESENCE_WINDOW_MS = 5 * 60_000

/**
 * Bot accounts that post via server APIs and never log in through the browser,
 * so `User.lastSeenAt` never updates. Chat presence treats these emails as
 * always online. Add another bot email here to extend the rule.
 */
export const ALWAYS_ONLINE_BOT_EMAILS = ['maximus@openline.us'] as const

/** True when `email` is an always-online chat bot (case-insensitive). */
export function isAlwaysOnlineBot(email: string | null | undefined): boolean {
  const normalized = (email ?? '').trim().toLowerCase()
  if (!normalized) return false
  return (ALWAYS_ONLINE_BOT_EMAILS as readonly string[]).includes(normalized)
}

/**
 * Chat presence: always-online bots are online regardless of lastSeenAt;
 * everyone else is online if seen within PRESENCE_WINDOW_MS.
 */
export function isChatUserOnline(
  user: { email?: string | null; lastSeenAt?: Date | string | null },
  now = Date.now(),
): boolean {
  if (isAlwaysOnlineBot(user.email)) return true
  if (!user.lastSeenAt) return false
  const seen = user.lastSeenAt instanceof Date
    ? user.lastSeenAt.getTime()
    : new Date(user.lastSeenAt).getTime()
  return Number.isFinite(seen) && now - seen < PRESENCE_WINDOW_MS
}

/** Normalize an unordered user pair to (user1Id, user2Id) by lexical order. */
export function normalizePair(a: string, b: string): { user1Id: string; user2Id: string } {
  return a < b ? { user1Id: a, user2Id: b } : { user1Id: b, user2Id: a }
}

/** Find (or create) the DM conversation between two users. */
export async function getOrCreateConversation(aId: string, bId: string): Promise<string> {
  const { user1Id, user2Id } = normalizePair(aId, bId)
  const convo = await prisma.chatConversation.upsert({
    where: { user1Id_user2Id: { user1Id, user2Id } },
    update: {},
    create: { user1Id, user2Id },
    select: { id: true },
  })
  return convo.id
}

/**
 * Whether `userId` may access a conversation — a participant of a group, or one
 * of the two parties in a DM. Returns the conversation (with group flag) or null.
 */
export async function getAccessibleConversation(userId: string, conversationId: string): Promise<{
  id: string; isGroup: boolean; title: string | null; lastReadAt: Date | null
} | null> {
  const convo = await prisma.chatConversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true, isGroup: true, title: true, user1Id: true, user2Id: true,
      participants: { where: { userId }, select: { lastReadAt: true } },
    },
  })
  if (!convo) return null
  if (convo.isGroup) {
    if (convo.participants.length === 0) return null // not a member
    return { id: convo.id, isGroup: true, title: convo.title, lastReadAt: convo.participants[0].lastReadAt ?? null }
  }
  if (convo.user1Id !== userId && convo.user2Id !== userId) return null
  return { id: convo.id, isGroup: false, title: null, lastReadAt: null }
}

/** Create a group conversation with the creator + the given members. */
export async function createGroupConversation(creatorId: string, title: string, memberIds: string[]): Promise<string> {
  const ids = Array.from(new Set([creatorId, ...memberIds]))
  const convo = await prisma.chatConversation.create({
    data: {
      isGroup: true,
      title: title.trim().slice(0, 120) || 'Group chat',
      createdById: creatorId,
      lastMessageAt: new Date(),
      participants: { create: ids.map(userId => ({ userId })) },
    },
    select: { id: true },
  })
  return convo.id
}
