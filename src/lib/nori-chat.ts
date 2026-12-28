/**
 * Shared helpers for the owner ↔ Nori 1:1 DM bridge.
 *
 * Only the owner's messages in that specific DM notify Nori. Group chats and
 * every other conversation are ignored.
 */
import { prisma } from '@/lib/prisma'
import { normalizePair } from '@/lib/chat'

export const DEFAULT_NORI_CHAT_USER_EMAIL = 'nori@openline.us'
export const DEFAULT_NORI_CHAT_OWNER_EMAIL = 'maurice@openline.us'

export type NoriChatUser = { id: string; email: string; name: string }

function readChatEmail(envName: string, fallback: string): string {
  const raw = process.env[envName]
  const value = (typeof raw === 'string' ? raw : fallback).trim().toLowerCase()
  return value || fallback
}

/** Nori's chat login email (NORI_CHAT_USER_EMAIL, default nori@openline.us). */
export function noriChatUserEmail(): string {
  return readChatEmail('NORI_CHAT_USER_EMAIL', DEFAULT_NORI_CHAT_USER_EMAIL)
}

/** Nori is a bot with no presence heartbeat, so chat always shows it online. */
export function isNoriChatUserEmail(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase() === noriChatUserEmail()
}

/** Owner's chat login email (NORI_CHAT_OWNER_EMAIL, default maurice@openline.us). */
export function noriChatOwnerEmail(): string {
  return readChatEmail('NORI_CHAT_OWNER_EMAIL', DEFAULT_NORI_CHAT_OWNER_EMAIL)
}

/**
 * Resolve the owner and Nori User rows by email (case-insensitive).
 * If both emails map to the same user id, returns `{ owner: null, nori: null }`.
 */
export async function getNoriChatUsers(): Promise<{ owner: NoriChatUser | null; nori: NoriChatUser | null }> {
  const ownerEmail = noriChatOwnerEmail()
  const noriEmail = noriChatUserEmail()
  const users = await prisma.user.findMany({
    where: {
      OR: [
        { email: { equals: ownerEmail, mode: 'insensitive' } },
        { email: { equals: noriEmail, mode: 'insensitive' } },
      ],
    },
    select: { id: true, email: true, name: true },
  })

  const owner = users.find(u => u.email.trim().toLowerCase() === ownerEmail) ?? null
  const nori = users.find(u => u.email.trim().toLowerCase() === noriEmail) ?? null
  if (owner && nori && owner.id === nori.id) return { owner: null, nori: null }
  return { owner, nori }
}

/** True when `convo` is the 1:1 (non-group) DM between `aId` and `bId`. */
export function isDmBetween(
  convo: { isGroup: boolean; user1Id: string | null; user2Id: string | null },
  aId: string,
  bId: string,
): boolean {
  if (convo.isGroup) return false
  const { user1Id, user2Id } = normalizePair(aId, bId)
  return convo.user1Id === user1Id && convo.user2Id === user2Id
}

/**
 * True only when the sender is the owner and `conversationId` is the 1:1 DM
 * between the owner and Nori. Missing users, Nori's own messages, group chats,
 * and every other conversation return false.
 */
export async function shouldNotifyNoriChat(senderId: string, conversationId: string): Promise<boolean> {
  const { owner, nori } = await getNoriChatUsers()
  if (!owner || !nori) return false
  if (senderId !== owner.id) return false

  const convo = await prisma.chatConversation.findUnique({
    where: { id: conversationId },
    select: { isGroup: true, user1Id: true, user2Id: true },
  })
  if (!convo) return false
  return isDmBetween(convo, owner.id, nori.id)
}
