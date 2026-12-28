/**
 * Chat Web Push helpers. Formats the notification preview the service worker
 * displays (`title`, `body`, `url`, `tag`) and fans a new chat message out to
 * every other participant. Failures are the caller's to catch — sending a
 * message must never depend on push succeeding.
 */
import { prisma } from '@/lib/prisma'
import { sendPushToUser, type PushPayload } from '@/lib/push'
import { noriChatUserEmail } from '@/lib/nori-chat'
import { chatActiveRecipientIds } from '@/lib/chat-active'

export const CHAT_PUSH_PREVIEW_MAX = 140
export const DEFAULT_CHAT_APP_URL = 'https://openlinemobility.vercel.app'

/** App URL opened when the recipient taps a chat notification. */
export function chatAppUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL || DEFAULT_CHAT_APP_URL
}

/** Collapse a chat message into a short push body. */
export function formatChatPushPreview(body?: string | null, fileName?: string | null): string {
  const text = (body ?? '').trim()
  if (text) {
    if (text.length <= CHAT_PUSH_PREVIEW_MAX) return text
    const slice = text.slice(0, CHAT_PUSH_PREVIEW_MAX)
    const lastSpace = slice.lastIndexOf(' ')
    const cut = (lastSpace >= 80 ? slice.slice(0, lastSpace) : slice).trimEnd()
    return `${cut}…`
  }
  const name = (fileName ?? '').trim()
  return name ? `Sent ${name}` : 'Sent an attachment'
}

export function chatPushTag(conversationId: string): string {
  return `olm-chat-${conversationId}`
}

export function chatPushPayload(opts: {
  title: string
  body?: string | null
  fileName?: string | null
  conversationId: string
}): PushPayload {
  return {
    title: opts.title,
    body: formatChatPushPreview(opts.body, opts.fileName),
    url: chatAppUrl(),
    tag: chatPushTag(opts.conversationId),
    kind: 'chat',
    conversationId: opts.conversationId,
  }
}

async function noriChatUserId(): Promise<string | null> {
  const nori = await prisma.user.findFirst({
    where: { email: { equals: noriChatUserEmail(), mode: 'insensitive' } },
    select: { id: true },
  })
  return nori?.id ?? null
}

/**
 * Recipients of a chat Web Push: every other participant, excluding the sender
 * and the Nori bot (Nori has no browser push subscriptions).
 */
export async function chatPushRecipientIds(opts: {
  conversationId: string
  senderId: string
  fallbackToUserId?: string
}): Promise<{ recipientIds: string[]; isGroup: boolean; groupTitle: string | null }> {
  const convo = await prisma.chatConversation.findUnique({
    where: { id: opts.conversationId },
    select: {
      isGroup: true,
      title: true,
      user1Id: true,
      user2Id: true,
      participants: { select: { userId: true } },
    },
  })

  let candidateIds: string[] = []
  if (!convo) {
    if (opts.fallbackToUserId) candidateIds = [opts.fallbackToUserId]
  } else if (convo.isGroup) {
    candidateIds = (convo.participants ?? []).map(p => p.userId)
  } else {
    candidateIds = [convo.user1Id, convo.user2Id].filter((id): id is string => !!id)
    if (candidateIds.length === 0 && opts.fallbackToUserId) candidateIds = [opts.fallbackToUserId]
  }

  const noriId = await noriChatUserId()
  const recipientIds = Array.from(new Set(
    candidateIds.filter(id => id !== opts.senderId && id !== noriId),
  ))

  return {
    recipientIds,
    isGroup: !!convo?.isGroup,
    groupTitle: convo?.title ?? null,
  }
}

/** Best-effort Web Push to every other chat participant. Never throws. */
export async function notifyChatMessagePush(opts: {
  conversationId: string
  senderId: string
  senderName: string
  body?: string | null
  fileName?: string | null
  fallbackToUserId?: string
}): Promise<void> {
  const { recipientIds, isGroup, groupTitle } = await chatPushRecipientIds({
    conversationId: opts.conversationId,
    senderId: opts.senderId,
    fallbackToUserId: opts.fallbackToUserId,
  })
  if (!recipientIds.length) return

  const groupName = (groupTitle ?? '').trim()
  const title = isGroup && groupName
    ? `${opts.senderName} in ${groupName}`
    : opts.senderName
  const payload = chatPushPayload({
    title,
    body: opts.body,
    fileName: opts.fileName,
    conversationId: opts.conversationId,
  })

  const activeIds = await chatActiveRecipientIds(recipientIds)
  const toNotify = recipientIds.filter(id => !activeIds.has(id))
  if (!toNotify.length) return

  await Promise.allSettled(toNotify.map(userId => sendPushToUser(userId, payload)))
}
