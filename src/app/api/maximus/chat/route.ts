/**
 * GET  /api/maximus/chat?threadId=&limit=
 * POST /api/maximus/chat  { threadId?, body, markRead? }
 *
 * Maximus bot access to the 1:1 Team Chat DM with Murray only.
 * Auth: Authorization: Bearer ${MAXIMUS_CS_BETA_KEY}
 * Listed in PUBLIC_PATHS in src/middleware.ts so Bearer requests are not
 * redirected to login. Never dispatches the Maximus chat webhook.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkMaximusCsBetaAuth } from '@/lib/maximus-auth'
import {
  clampChatLimit,
  findMaximusMurrayDm,
  getOrCreateMaximusMurrayDm,
  listMaximusMurrayMessages,
  loadMaximusChatPair,
  participantsPayload,
  resolveMaximusMurrayThread,
  serializeChatMessage,
} from '@/lib/maximus-chat'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const pair = await loadMaximusChatPair()
  if (!pair) {
    return NextResponse.json({ error: 'Chat users not found' }, { status: 404 })
  }

  const threadIdParam = req.nextUrl.searchParams.get('threadId')?.trim() || undefined
  const limit = clampChatLimit(req.nextUrl.searchParams.get('limit'))
  const participants = participantsPayload(pair)

  let threadId: string | null = null
  if (threadIdParam) {
    const resolved = await resolveMaximusMurrayThread(pair, threadIdParam)
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    }
    threadId = resolved.threadId
  } else {
    const existing = await findMaximusMurrayDm(pair)
    threadId = existing?.id ?? null
  }

  if (!threadId) {
    return NextResponse.json({ threadId: null, participants, messages: [] })
  }

  const messages = await listMaximusMurrayMessages(threadId, limit)
  return NextResponse.json({ threadId, participants, messages })
}

export async function POST(req: NextRequest) {
  const authErr = checkMaximusCsBetaAuth(req)
  if (authErr) return authErr

  const pair = await loadMaximusChatPair()
  if (!pair) {
    return NextResponse.json({ error: 'Chat users not found' }, { status: 404 })
  }

  const raw = await req.json().catch(() => null) as {
    threadId?: unknown
    body?: unknown
    markRead?: unknown
  } | null
  if (!raw || typeof raw !== 'object') {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }

  const body = typeof raw.body === 'string' ? raw.body.trim() : ''
  if (!body) {
    return NextResponse.json({ error: 'body is required' }, { status: 400 })
  }

  const threadIdParam = typeof raw.threadId === 'string' ? raw.threadId.trim() : ''
  let threadId: string
  if (threadIdParam) {
    const resolved = await resolveMaximusMurrayThread(pair, threadIdParam)
    if (!resolved.ok) {
      return NextResponse.json({ error: resolved.error }, { status: resolved.status })
    }
    threadId = resolved.threadId
  } else {
    threadId = await getOrCreateMaximusMurrayDm(pair)
  }

  const now = new Date()
  const msg = await prisma.chatMessage.create({
    data: {
      conversationId: threadId,
      senderId: pair.maximus.id,
      kind: 'MESSAGE',
      body,
    },
    include: { sender: { select: { email: true, name: true } } },
  })
  await prisma.chatConversation.update({
    where: { id: threadId },
    data: { lastMessageAt: now },
  })

  // Default: Maximus has read the thread (same unread model as opening a DM).
  if (raw.markRead !== false) {
    await prisma.chatMessage.updateMany({
      where: { conversationId: threadId, senderId: pair.murray.id, readAt: null },
      data: { readAt: now },
    })
    await prisma.chatParticipant.upsert({
      where: { conversationId_userId: { conversationId: threadId, userId: pair.maximus.id } },
      update: { lastReadAt: now },
      create: { conversationId: threadId, userId: pair.maximus.id, lastReadAt: now },
    })
  }

  return NextResponse.json(
    { threadId, message: serializeChatMessage(msg) },
    { status: 201 },
  )
}
