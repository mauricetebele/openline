/**
 * GET  /api/chat/messages?withUserId=&before=&around=&q=&limit=
 *   Messages in my DM with another user, returned oldest→newest for display.
 *   - default: latest `limit` messages
 *   - before=<iso>: the page of messages older than that (infinite scroll up)
 *   - around=<iso>: jump to a date — messages from that day forward
 *   - q=<text>: search this conversation's message bodies
 * POST /api/chat/messages  { toUserId, body?, file?: { name, contentType, dataBase64, size } }
 *   Send a message (and/or a file) to another internal user.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, getOrCreateConversation, getAccessibleConversation } from '@/lib/chat'
import { notifyNoriChat } from '@/lib/nori'
import { shouldNotifyNoriChat } from '@/lib/nori-chat'
import { maybeDispatchMaximusChatWebhook } from '@/lib/maximus-chat'
import { notifyChatMessagePush } from '@/lib/chat-push'
import { summarizeChatReactions } from '@/lib/chat-reactions'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const MAX_FILE_BYTES = 8 * 1024 * 1024

// Quoted preview of the message being replied to (WhatsApp-style).
const replyToSelect = {
  select: { id: true, senderId: true, body: true, fileName: true, deletedAt: true, sender: { select: { name: true } } },
} as const
function serializeReplyTo(r: { id: string; senderId: string; body: string | null; fileName: string | null; deletedAt: Date | null; sender: { name: string | null } } | null) {
  if (!r) return null
  const snippet = r.deletedAt ? 'Unsent message' : (r.body ?? (r.fileName ? `📎 ${r.fileName}` : ''))
  return { id: r.id, senderName: r.sender?.name ?? 'Someone', snippet: snippet.slice(0, 140), deleted: r.deletedAt != null }
}

export async function GET(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const sp = req.nextUrl.searchParams
  const withUserId = sp.get('withUserId')?.trim()
  const conversationIdParam = sp.get('conversationId')?.trim()
  if (!withUserId && !conversationIdParam) return NextResponse.json({ error: 'withUserId or conversationId required' }, { status: 400 })
  const limit = Math.min(100, Math.max(1, Number(sp.get('limit') ?? '40')))
  const q = sp.get('q')?.trim()
  const before = sp.get('before')?.trim()
  const around = sp.get('around')?.trim()

  let conversationId: string
  if (conversationIdParam) {
    const acc = await getAccessibleConversation(me.dbId, conversationIdParam)
    if (!acc) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    conversationId = acc.id
  } else {
    conversationId = await getOrCreateConversation(me.dbId, withUserId!)
  }
  const base = { conversationId }

  let rows
  if (q) {
    rows = await prisma.chatMessage.findMany({
      where: { ...base, body: { contains: q, mode: 'insensitive' } },
      orderBy: { createdAt: 'desc' }, take: limit,
      include: {
        sender: { select: { id: true, name: true } },
        reactions: { include: { user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
        replyTo: replyToSelect,
      },
    })
    rows.reverse()
  } else if (around) {
    const from = new Date(around)
    rows = await prisma.chatMessage.findMany({
      where: { ...base, createdAt: { gte: from } },
      orderBy: { createdAt: 'asc' }, take: limit,
      include: {
        sender: { select: { id: true, name: true } },
        reactions: { include: { user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
        replyTo: replyToSelect,
      },
    })
  } else {
    rows = await prisma.chatMessage.findMany({
      where: before ? { ...base, createdAt: { lt: new Date(before) } } : base,
      orderBy: { createdAt: 'desc' }, take: limit,
      include: {
        sender: { select: { id: true, name: true } },
        reactions: { include: { user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
        replyTo: replyToSelect,
      },
    })
    rows.reverse()
  }

  const hasOlder = rows.length > 0
    ? (await prisma.chatMessage.count({ where: { ...base, createdAt: { lt: rows[0].createdAt } } })) > 0
    : false

  return NextResponse.json({
    conversationId,
    messages: rows.map(m => ({
      id: m.id, senderId: m.senderId, senderName: m.sender.name, mine: m.senderId === me.dbId,
      kind: m.kind, body: m.body,
      fileName: m.fileName, fileUrl: m.fileUrl, fileSize: m.fileSize, fileMimeType: m.fileMimeType,
      readAt: m.readAt?.toISOString() ?? null, createdAt: m.createdAt.toISOString(),
      editedAt: m.editedAt?.toISOString() ?? null, deleted: m.deletedAt != null,
      replyTo: serializeReplyTo(m.replyTo ?? null),
      reactions: summarizeChatReactions(m.reactions ?? [], me.dbId),
    })),
    hasOlder,
  })
}

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const b = await req.json().catch(() => ({})) as {
    toUserId?: string
    conversationId?: string
    body?: string
    replyToId?: string
    file?: { name: string; contentType: string; dataBase64: string; size?: number }
  }
  if (!b.toUserId && !b.conversationId) return NextResponse.json({ error: 'toUserId or conversationId required' }, { status: 400 })
  const body = typeof b.body === 'string' ? b.body.trim() : ''
  if (!body && !b.file) return NextResponse.json({ error: 'Nothing to send' }, { status: 400 })

  // Resolve the target conversation — a group I'm in, or a DM with a user.
  let conversationId: string
  if (b.conversationId) {
    const acc = await getAccessibleConversation(me.dbId, b.conversationId)
    if (!acc) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    conversationId = acc.id
  } else {
    const target = await prisma.user.findUnique({ where: { id: b.toUserId! }, select: { id: true } })
    if (!target) return NextResponse.json({ error: 'Recipient not found' }, { status: 404 })
    conversationId = await getOrCreateConversation(me.dbId, b.toUserId!)
  }

  let fileFields: { fileName: string; fileUrl: string; fileSize: number; fileMimeType: string } | null = null
  if (b.file?.dataBase64) {
    const buf = Buffer.from(b.file.dataBase64, 'base64')
    if (buf.length > MAX_FILE_BYTES) return NextResponse.json({ error: 'File too large (max 8 MB)' }, { status: 400 })
    const { put } = await import('@vercel/blob')
    const safeName = (b.file.name || 'file').replace(/[\r\n"/\\]/g, '').slice(0, 200) || 'file'
    const blob = await put(`chat/${me.dbId}-${safeName}`, buf, { access: 'public', addRandomSuffix: true, contentType: b.file.contentType || 'application/octet-stream' })
    fileFields = { fileName: safeName, fileUrl: blob.url, fileSize: buf.length, fileMimeType: b.file.contentType || 'application/octet-stream' }
  }

  // Validate the quoted message belongs to this same conversation.
  let replyToId: string | null = null
  if (b.replyToId) {
    const parent = await prisma.chatMessage.findFirst({
      where: { id: b.replyToId, conversationId },
      select: { id: true },
    })
    replyToId = parent?.id ?? null
  }

  const now = new Date()
  const msg = await prisma.chatMessage.create({
    data: {
      conversationId, senderId: me.dbId, kind: 'MESSAGE', body: body || null,
      ...(replyToId ? { replyToId } : {}),
      ...(fileFields ?? {}),
    },
    include: { replyTo: replyToSelect },
  })
  await prisma.chatConversation.update({ where: { id: conversationId }, data: { lastMessageAt: now } })

  // Best-effort Web Push to every other participant. Awaited so Vercel does not
  // freeze the isolate first; failures never affect message sending.
  try {
    await notifyChatMessagePush({
      conversationId,
      senderId: me.dbId,
      senderName: me.name,
      body: msg.body,
      fileName: msg.fileName,
      fallbackToUserId: b.toUserId,
    })
  } catch (err) {
    console.error('[chat] web push failed', err)
  }

  // Await the webhook so Vercel finishes the call before freezing the isolate.
  // Failures never break message sending.
  try {
    if (await shouldNotifyNoriChat(me.dbId, conversationId)) {
      await notifyNoriChat({
        messageId: msg.id,
        conversationId,
        senderId: me.dbId,
        senderName: me.name,
        body: msg.body,
        fileUrl: msg.fileUrl,
        fileName: msg.fileName,
        createdAt: msg.createdAt.toISOString(),
      })
    }
  } catch (err) {
    console.error('[nori-chat] DM detection failed', err)
  }

  // Murray → Maximus 1:1 DM only. Failures never fail the chat send.
  await maybeDispatchMaximusChatWebhook({
    conversationId,
    senderId: me.dbId,
    senderEmail: me.email,
    senderName: me.name,
    messageId: msg.id,
    body: msg.body ?? '',
    createdAt: msg.createdAt,
  })

  return NextResponse.json({
    id: msg.id, senderId: me.dbId, senderName: me.name, mine: true, kind: 'MESSAGE',
    body: msg.body, fileName: msg.fileName, fileUrl: msg.fileUrl, fileSize: msg.fileSize, fileMimeType: msg.fileMimeType,
    readAt: null, createdAt: msg.createdAt.toISOString(),
    editedAt: null, deleted: false,
    replyTo: serializeReplyTo(msg.replyTo ?? null),
    reactions: [],
  })
}
