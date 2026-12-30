/**
 * PATCH  /api/chat/messages/[id]  { body }  — edit a sent text message.
 * DELETE /api/chat/messages/[id]            — unsend (soft-delete) a message.
 *
 * Only the original sender may edit or unsend their own message. NUDGE messages
 * cannot be edited. Unsending keeps the row as a tombstone (content cleared) so
 * ordering/threading stays intact; the UI renders it as "unsent".
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat } from '@/lib/chat'

export const dynamic = 'force-dynamic'

// Edit / unsend are only allowed within this window after a message is sent.
const EDIT_WINDOW_MS = 3 * 60 * 60 * 1000

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const b = (await req.json().catch(() => ({}))) as { body?: string }
  const body = typeof b.body === 'string' ? b.body.trim() : ''

  const msg = await prisma.chatMessage.findUnique({
    where: { id: params.id },
    select: { id: true, senderId: true, kind: true, deletedAt: true, fileUrl: true, createdAt: true },
  })
  if (!msg) return NextResponse.json({ error: 'Message not found' }, { status: 404 })
  if (msg.senderId !== me.dbId) return NextResponse.json({ error: 'You can only edit your own messages' }, { status: 403 })
  if (msg.deletedAt) return NextResponse.json({ error: 'This message was unsent' }, { status: 409 })
  if (msg.kind !== 'MESSAGE') return NextResponse.json({ error: 'This message cannot be edited' }, { status: 400 })
  if (Date.now() - msg.createdAt.getTime() > EDIT_WINDOW_MS) return NextResponse.json({ error: 'Messages can only be edited within 3 hours of sending' }, { status: 403 })
  if (!body && !msg.fileUrl) return NextResponse.json({ error: 'Message cannot be empty' }, { status: 400 })

  const updated = await prisma.chatMessage.update({
    where: { id: msg.id },
    data: { body: body || null, editedAt: new Date() },
    select: { body: true, editedAt: true },
  })
  return NextResponse.json({ ok: true, body: updated.body, editedAt: updated.editedAt?.toISOString() ?? null })
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const msg = await prisma.chatMessage.findUnique({
    where: { id: params.id },
    select: { id: true, senderId: true, deletedAt: true, createdAt: true },
  })
  if (!msg) return NextResponse.json({ error: 'Message not found' }, { status: 404 })
  if (msg.senderId !== me.dbId) return NextResponse.json({ error: 'You can only unsend your own messages' }, { status: 403 })
  if (msg.deletedAt) return NextResponse.json({ ok: true, deleted: true })
  if (Date.now() - msg.createdAt.getTime() > EDIT_WINDOW_MS) return NextResponse.json({ error: 'Messages can only be unsent within 3 hours of sending' }, { status: 403 })

  await prisma.chatMessage.update({
    where: { id: msg.id },
    data: { deletedAt: new Date(), body: null, fileName: null, fileUrl: null, fileSize: null, fileMimeType: null },
  })
  return NextResponse.json({ ok: true, deleted: true })
}
