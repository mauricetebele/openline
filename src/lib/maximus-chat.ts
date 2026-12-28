/**
 * Maximus 1:1 Team Chat bridge.
 *
 * Scope is strictly the DM between maurice@openline.us and maximus@openline.us.
 * Group chats and any other user's thread are out of scope.
 */
import { createHmac } from 'crypto'
import { prisma } from '@/lib/prisma'
import { getOrCreateConversation, normalizePair } from '@/lib/chat'

export const MAXIMUS_CHAT_MURRAY_EMAIL = 'maurice@openline.us'
export const MAXIMUS_CHAT_MAXIMUS_EMAIL = 'maximus@openline.us'
export const MAXIMUS_CHAT_WEBHOOK_EVENT = 'openline.chat.dm'
export const MAXIMUS_CHAT_WEBHOOK_TIMEOUT_MS = 4_000
export const MAXIMUS_CHAT_DEFAULT_LIMIT = 20

export type MaximusChatUser = { id: string; email: string; name: string }

export type MaximusChatPair = {
  murray: MaximusChatUser
  maximus: MaximusChatUser
}

export function emailsEqual(a: string | null | undefined, b: string): boolean {
  return (a ?? '').trim().toLowerCase() === b.trim().toLowerCase()
}

export function clampChatLimit(raw: string | null | undefined): number {
  const n = Number(raw ?? MAXIMUS_CHAT_DEFAULT_LIMIT)
  if (!Number.isFinite(n)) return MAXIMUS_CHAT_DEFAULT_LIMIT
  return Math.min(100, Math.max(1, Math.trunc(n)))
}

export async function findUserByEmail(email: string): Promise<MaximusChatUser | null> {
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true, name: true },
  })
  return user
}

export async function loadMaximusChatPair(): Promise<MaximusChatPair | null> {
  const [murray, maximus] = await Promise.all([
    findUserByEmail(MAXIMUS_CHAT_MURRAY_EMAIL),
    findUserByEmail(MAXIMUS_CHAT_MAXIMUS_EMAIL),
  ])
  if (!murray || !maximus) return null
  return { murray, maximus }
}

export function participantsPayload(pair: MaximusChatPair) {
  return [
    { id: pair.murray.id, email: pair.murray.email, name: pair.murray.name },
    { id: pair.maximus.id, email: pair.maximus.email, name: pair.maximus.name },
  ]
}

/** True when this conversation is the 1:1 DM between Murray and Maximus. */
export function isMaximusMurrayDm(
  convo: { isGroup: boolean; user1Id: string | null; user2Id: string | null },
  pair: MaximusChatPair,
): boolean {
  if (convo.isGroup) return false
  if (!convo.user1Id || !convo.user2Id) return false
  const { user1Id, user2Id } = normalizePair(pair.murray.id, pair.maximus.id)
  return convo.user1Id === user1Id && convo.user2Id === user2Id
}

export async function findMaximusMurrayDm(pair: MaximusChatPair): Promise<{ id: string } | null> {
  const { user1Id, user2Id } = normalizePair(pair.murray.id, pair.maximus.id)
  const convo = await prisma.chatConversation.findUnique({
    where: { user1Id_user2Id: { user1Id, user2Id } },
    select: { id: true, isGroup: true, user1Id: true, user2Id: true },
  })
  if (!convo || !isMaximusMurrayDm(convo, pair)) return null
  return { id: convo.id }
}

export async function getOrCreateMaximusMurrayDm(pair: MaximusChatPair): Promise<string> {
  return getOrCreateConversation(pair.murray.id, pair.maximus.id)
}

/**
 * Resolve a requested threadId against the allowed 1:1 DM.
 * Missing conversation → 404. Group / other users' thread → 403.
 */
export async function resolveMaximusMurrayThread(
  pair: MaximusChatPair,
  threadId: string,
): Promise<{ ok: true; threadId: string } | { ok: false; status: 403 | 404; error: string }> {
  const convo = await prisma.chatConversation.findUnique({
    where: { id: threadId },
    select: { id: true, isGroup: true, user1Id: true, user2Id: true },
  })
  if (!convo) return { ok: false, status: 404, error: 'Thread not found' }
  if (!isMaximusMurrayDm(convo, pair)) {
    return { ok: false, status: 403, error: 'Forbidden' }
  }
  return { ok: true, threadId: convo.id }
}

export function serializeChatMessage(m: {
  id: string
  body: string | null
  senderId: string
  createdAt: Date
  sender: { email: string; name: string }
}) {
  return {
    id: m.id,
    body: m.body,
    senderId: m.senderId,
    senderEmail: m.sender.email,
    senderName: m.sender.name,
    createdAt: m.createdAt.toISOString(),
  }
}

export async function listMaximusMurrayMessages(threadId: string, limit: number) {
  const rows = await prisma.chatMessage.findMany({
    where: { conversationId: threadId },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { sender: { select: { email: true, name: true } } },
  })
  rows.reverse()
  return rows.map(serializeChatMessage)
}

/** Stripe-style HMAC: HMAC-SHA256(secret, `${t}.${body}`) as hex. */
export function signMaximusChatBody(secret: string, rawBody: string, nowMs = Date.now()): string {
  const t = Math.floor(nowMs / 1000)
  const v1 = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')
  return `t=${t},v1=${v1}`
}

export type MaximusChatWebhookPayload = {
  event: typeof MAXIMUS_CHAT_WEBHOOK_EVENT
  threadId: string
  messageId: string
  senderEmail: string
  senderName: string
  recipientEmail: typeof MAXIMUS_CHAT_MAXIMUS_EMAIL
  body: string
  createdAt: string
}

export function buildMaximusChatWebhookPayload(opts: {
  threadId: string
  messageId: string
  senderEmail: string
  senderName: string
  body: string
  createdAt: Date | string
}): MaximusChatWebhookPayload {
  return {
    event: MAXIMUS_CHAT_WEBHOOK_EVENT,
    threadId: opts.threadId,
    messageId: opts.messageId,
    senderEmail: opts.senderEmail,
    senderName: opts.senderName,
    recipientEmail: MAXIMUS_CHAT_MAXIMUS_EMAIL,
    body: opts.body,
    createdAt: typeof opts.createdAt === 'string' ? opts.createdAt : opts.createdAt.toISOString(),
  }
}

/**
 * POST the Murray → Maximus DM webhook. Failures are logged and swallowed so
 * the user's chat send still succeeds. No-op when MAXIMUS_CHAT_WEBHOOK_URL is unset.
 */
export async function postMaximusChatWebhook(
  payload: MaximusChatWebhookPayload,
  opts?: { fetchImpl?: typeof fetch; nowMs?: number },
): Promise<void> {
  const url = process.env.MAXIMUS_CHAT_WEBHOOK_URL?.trim()
  if (!url) return

  const rawBody = JSON.stringify(payload)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const secret = process.env.MAXIMUS_CHAT_WEBHOOK_SECRET?.trim()
  if (secret) {
    headers['X-Maximus-Signature'] = signMaximusChatBody(secret, rawBody, opts?.nowMs ?? Date.now())
  }

  const fetchImpl = opts?.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MAXIMUS_CHAT_WEBHOOK_TIMEOUT_MS)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: rawBody,
      signal: controller.signal,
    })
    if (res.status < 200 || res.status >= 300) {
      console.error(`[maximus-chat] webhook returned HTTP ${res.status}`)
    }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    console.error(
      aborted
        ? '[maximus-chat] webhook timed out'
        : '[maximus-chat] webhook failed',
      err,
    )
  } finally {
    clearTimeout(timer)
  }
}

/**
 * After a Team Chat message is saved, notify Maximus only when Murray sent
 * that message in the Murray ↔ Maximus 1:1 DM. Never fires for Maximus's own
 * messages (loop prevention) or for groups / other threads.
 */
export async function maybeDispatchMaximusChatWebhook(opts: {
  conversationId: string
  senderId: string
  senderEmail: string
  senderName: string
  messageId: string
  body: string
  createdAt: Date
  fetchImpl?: typeof fetch
}): Promise<void> {
  try {
    if (!process.env.MAXIMUS_CHAT_WEBHOOK_URL?.trim()) return
    if (!emailsEqual(opts.senderEmail, MAXIMUS_CHAT_MURRAY_EMAIL)) return

    const pair = await loadMaximusChatPair()
    if (!pair) return
    if (opts.senderId !== pair.murray.id) return

    const convo = await prisma.chatConversation.findUnique({
      where: { id: opts.conversationId },
      select: { id: true, isGroup: true, user1Id: true, user2Id: true },
    })
    if (!convo || !isMaximusMurrayDm(convo, pair)) return

    await postMaximusChatWebhook(
      buildMaximusChatWebhookPayload({
        threadId: convo.id,
        messageId: opts.messageId,
        senderEmail: pair.murray.email,
        senderName: opts.senderName || pair.murray.name,
        body: opts.body,
        createdAt: opts.createdAt,
      }),
      { fetchImpl: opts.fetchImpl },
    )
  } catch (err) {
    console.error('[maximus-chat] webhook dispatch failed', err)
  }
}
