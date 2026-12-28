/**
 * Chat-open presence. `User.chatActiveAt` is a heartbeat written while the
 * Team Chat UI is open and visible. Chat Web Push is skipped when that
 * timestamp is fresh, so iOS Safari never has to suppress a push in the
 * service worker (which would violate userVisibleOnly).
 *
 * `lastSeenAt` is general app presence (5 min) and is not used here.
 */
import { prisma } from '@/lib/prisma'

/** Skip chat push when chatActiveAt is newer than this. */
export const CHAT_ACTIVE_WINDOW_MS = 20_000

/** Client heartbeat interval; must stay well under CHAT_ACTIVE_WINDOW_MS. */
export const CHAT_ACTIVE_HEARTBEAT_MS = 10_000

export function isChatActiveNow(
  chatActiveAt: Date | string | null | undefined,
  now = Date.now(),
): boolean {
  if (!chatActiveAt) return false
  const t = chatActiveAt instanceof Date
    ? chatActiveAt.getTime()
    : new Date(chatActiveAt).getTime()
  return Number.isFinite(t) && now - t < CHAT_ACTIVE_WINDOW_MS
}

export async function setChatActive(userId: string, active: boolean): Promise<Date | null> {
  const chatActiveAt = active ? new Date() : null
  await prisma.user.update({
    where: { id: userId },
    data: { chatActiveAt },
  })
  return chatActiveAt
}

/** True when this recipient currently has chat open and visible. */
export async function shouldSkipChatPush(userId: string, now = Date.now()): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { chatActiveAt: true },
  })
  return isChatActiveNow(user?.chatActiveAt, now)
}

/** Recipient ids whose chat is currently open and visible. */
export async function chatActiveRecipientIds(
  userIds: string[],
  now = Date.now(),
): Promise<Set<string>> {
  if (!userIds.length) return new Set()
  const rows = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, chatActiveAt: true },
  })
  return new Set(rows.filter(r => isChatActiveNow(r.chatActiveAt, now)).map(r => r.id))
}
