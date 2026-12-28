/**
 * /api/nori/chat — Nori reads and replies in the owner ↔ Nori 1:1 DM.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (checkNoriResultAuth). Listed in PUBLIC_PATHS in src/middleware.ts.
 *
 * GET  ?limit=20&after=<iso>
 *   Latest messages in that DM (oldest→newest). Does not create the conversation.
 * POST { body: string, markRead?: boolean = true }
 *   Nori sends a reply as noriUser. Optionally marks unread owner messages read.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { checkNoriResultAuth } from '@/lib/nori-auth'
import { getOrCreateConversation, normalizePair } from '@/lib/chat'
import { getNoriChatUsers } from '@/lib/nori-chat'
import { sendPushToUser } from '@/lib/push'
import { chatPushPayload } from '@/lib/chat-push'
import { shouldSkipChatPush } from '@/lib/chat-active'

export const dynamic = 'force-dynamic'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50
const MAX_BODY_CHARS = 10_000

function parseLimit(raw: string | null): { ok: true; limit: number } | { ok: false } {
  if (raw == null || raw === '') return { ok: true, limit: DEFAULT_LIMIT }
  if (!/^\d+$/.test(raw)) return { ok: false }
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) return { ok: false }
  return { ok: true, limit: Math.min(MAX_LIMIT, n) }
}

function parseAfter(raw: string | null): { ok: true; after: Date | null } | { ok: false } {
  if (raw == null || raw === '') return { ok: true, after: null }
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return { ok: false }
  return { ok: true, after: d }
}

export async function GET(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  const limitParsed = parseLimit(req.nextUrl.searchParams.get('limit'))
  if (!limitParsed.ok) {
    return NextResponse.json({ ok: false, error: 'limit must be a positive integer' }, { status: 400 })
  }
  const afterParsed = parseAfter(req.nextUrl.searchParams.get('after'))
  if (!afterParsed.ok) {
    return NextResponse.json({ ok: false, error: 'after must be a valid ISO date' }, { status: 400 })
  }

  const { owner, nori } = await getNoriChatUsers()
  if (!owner || !nori) {
    return NextResponse.json({ ok: false, error: 'Nori chat users not found' }, { status: 404 })
  }

  const { user1Id, user2Id } = normalizePair(owner.id, nori.id)
  const convo = await prisma.chatConversation.findUnique({
    where: { user1Id_user2Id: { user1Id, user2Id } },
    select: { id: true, isGroup: true },
  })
  if (!convo || convo.isGroup) {
    return NextResponse.json({ ok: true, conversationId: null, messages: [] })
  }

  const { limit } = limitParsed
  const after = afterParsed.after
  let rows
  if (after) {
    rows = await prisma.chatMessage.findMany({
      where: { conversationId: convo.id, createdAt: { gt: after } },
      orderBy: { createdAt: 'asc' },
      take: limit,
      include: { sender: { select: { id: true, name: true } } },
    })
  } else {
    rows = await prisma.chatMessage.findMany({
      where: { conversationId: convo.id },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { sender: { select: { id: true, name: true } } },
    })
    rows.reverse()
  }

  return NextResponse.json({
    ok: true,
    conversationId: convo.id,
    ownerUser: owner,
    noriUser: nori,
    messages: rows.map(m => ({
      id: m.id,
      senderId: m.senderId,
      senderName: m.sender.name,
      fromOwner: m.senderId === owner.id,
      kind: m.kind,
      body: m.body,
      fileName: m.fileName,
      fileUrl: m.fileUrl,
      fileSize: m.fileSize,
      fileMimeType: m.fileMimeType,
      readAt: m.readAt?.toISOString() ?? null,
      createdAt: m.createdAt.toISOString(),
    })),
  })
}

export async function POST(req: NextRequest) {
  const denied = checkNoriResultAuth(req)
  if (denied) return denied

  let json: unknown
  try { json = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
  }
  if (!json || typeof json !== 'object') {
    return NextResponse.json({ ok: false, error: 'Invalid body' }, { status: 400 })
  }

  const raw = json as { body?: unknown; markRead?: unknown }
  const body = typeof raw.body === 'string' ? raw.body.trim() : ''
  if (!body) {
    return NextResponse.json({ ok: false, error: 'body is required' }, { status: 400 })
  }
  if (body.length > MAX_BODY_CHARS) {
    return NextResponse.json({ ok: false, error: `body must be at most ${MAX_BODY_CHARS} characters` }, { status: 400 })
  }

  let markRead = true
  if (raw.markRead !== undefined) {
    if (typeof raw.markRead !== 'boolean') {
      return NextResponse.json({ ok: false, error: 'markRead must be a boolean' }, { status: 400 })
    }
    markRead = raw.markRead
  }

  const { owner, nori } = await getNoriChatUsers()
  if (!owner || !nori) {
    return NextResponse.json({ ok: false, error: 'Nori chat users not found' }, { status: 404 })
  }

  const conversationId = await getOrCreateConversation(owner.id, nori.id)
  const now = new Date()
  const msg = await prisma.chatMessage.create({
    data: { conversationId, senderId: nori.id, kind: 'MESSAGE', body },
  })
  await prisma.chatConversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: now },
  })

  // Await so Vercel finishes Web Push before freezing the isolate. Failures
  // never change the HTTP 200 reply. Skip when the owner has chat open and
  // visible (fresh chatActiveAt) so iOS does not get a duplicate banner.
  try {
    if (!(await shouldSkipChatPush(owner.id))) {
      await sendPushToUser(owner.id, chatPushPayload({
        title: nori.name || 'Nori',
        body,
        conversationId,
      }))
    }
  } catch (err) {
    console.error('[nori-chat] web push failed', err)
  }

  let markedRead = 0
  if (markRead) {
    const res = await prisma.chatMessage.updateMany({
      where: { conversationId, senderId: owner.id, readAt: null },
      data: { readAt: now },
    })
    markedRead = res.count
  }

  return NextResponse.json({
    ok: true,
    message: {
      id: msg.id,
      conversationId,
      senderId: nori.id,
      body: msg.body,
      createdAt: msg.createdAt.toISOString(),
    },
    markedRead,
  })
}
