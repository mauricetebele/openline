/**
 * POST /api/cs-beta/[id]/follow-up-attachments
 * Upload files for a follow-up "Send a Message" composer. Does not write the
 * thread's pending-draft outboundAttachments queue.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import {
  normalizeOutboundContentType,
  sanitizeAttachmentFilename,
  storeOutboundCsBetaFile,
  validateOutboundAttachments,
} from '@/lib/cs-beta/attachments'
import { serializeAttachments } from '@/lib/cs-beta/serialize'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: { id: true },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  const formData = await req.formData() as unknown as globalThis.FormData
  const files = [
    ...formData.getAll('file'),
    ...formData.getAll('files'),
  ].filter((f): f is File => typeof File !== 'undefined' && f instanceof File)

  const existing = serializeAttachments(
    (() => {
      try { return JSON.parse(String(formData.get('existing') || '[]')) } catch { return [] }
    })(),
  )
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
    return NextResponse.json({ ok: true, attachments: [...existing, ...stored], uploaded: stored })
  } catch (err) {
    console.error('[cs-beta] follow-up upload failed:', err)
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Upload failed' },
      { status: 500 },
    )
  }
}
