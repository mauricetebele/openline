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
