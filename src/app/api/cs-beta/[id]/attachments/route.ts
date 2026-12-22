/**
 * POST /api/cs-beta/[id]/attachments — upload one or more outbound reply files.
 * DELETE /api/cs-beta/[id]/attachments — remove a queued file by url.
 * Admin only. Files stay on the thread so a failed send can be retried.
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { serializeAttachments } from '@/lib/cs-beta/serialize'
import {
  normalizeOutboundContentType,
  sanitizeAttachmentFilename,
  storeOutboundCsBetaFile,
  validateOutboundAttachments,
} from '@/lib/cs-beta/attachments'

export const dynamic = 'force-dynamic'

const EDITABLE = new Set(['NEEDS_REVIEW', 'APPROVED', 'SEND_FAILED', 'REJECTED'])

async function loadEditableThread(id: string): Promise<
  | { error: NextResponse }
  | { thread: { id: string }; existing: ReturnType<typeof serializeAttachments> }
> {
  const thread = await prisma.csBetaThread.findUnique({
    where: { id },
    select: { id: true, status: true, outboundAttachments: true },
  })
  if (!thread) return { error: NextResponse.json({ error: 'Thread not found' }, { status: 404 }) }
  if (thread.status === 'SENT' || !EDITABLE.has(thread.status)) {
    return { error: NextResponse.json({ error: 'Attachments can only be changed before the reply is sent.' }, { status: 409 }) }
  }
  return { thread, existing: serializeAttachments(thread.outboundAttachments) }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const loaded = await loadEditableThread(params.id)
  if ('error' in loaded) return loaded.error
  const { thread, existing } = loaded

  const formData = await req.formData() as unknown as globalThis.FormData
  const files = [
    ...formData.getAll('file'),
    ...formData.getAll('files'),
  ].filter((f): f is File => typeof File !== 'undefined' && f instanceof File)

  const incoming = files.map(file => ({
    filename: sanitizeAttachmentFilename(file.name),
    contentType: normalizeOutboundContentType(file.name, file.type),
    size: file.size,
  }))
  const check = validateOutboundAttachments(incoming, existing)
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 })

  try {
    const stored = []
    for (const file of files) {
      const buffer = Buffer.from(await file.arrayBuffer())
      stored.push(await storeOutboundCsBetaFile({
        filename: file.name,
        contentType: file.type,
        buffer,
      }))
    }
    const outboundAttachments = [...existing, ...stored]
    await prisma.csBetaThread.update({
      where: { id: thread.id },
      data: { outboundAttachments: outboundAttachments as unknown as Prisma.InputJsonValue },
    })
    return NextResponse.json({ ok: true, attachments: outboundAttachments, uploaded: stored })
  } catch (err) {
    console.error('[cs-beta] outbound upload failed:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Upload failed' },
      { status: 500 },
    )
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const loaded = await loadEditableThread(params.id)
  if ('error' in loaded) return loaded.error
  const { thread, existing } = loaded

  const body = await req.json().catch(() => ({})) as { url?: string; filename?: string }
  if (!body.url && !body.filename) {
    return NextResponse.json({ error: 'url or filename is required' }, { status: 400 })
  }

  const outboundAttachments = existing.filter(a => {
    if (body.url) return a.url !== body.url
    return a.filename !== body.filename
  })
  await prisma.csBetaThread.update({
    where: { id: thread.id },
    data: {
      outboundAttachments: outboundAttachments.length
        ? outboundAttachments as unknown as Prisma.InputJsonValue
        : Prisma.DbNull,
    },
  })
  return NextResponse.json({ ok: true, attachments: outboundAttachments })
}
