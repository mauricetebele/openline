/**
 * GET /api/cs-beta/files/[name]
 * Serves locally stored CS Beta outbound attachments when Vercel Blob is not configured.
 */
import { NextRequest, NextResponse } from 'next/server'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { readLocalCsBetaFile } from '@/lib/cs-beta/attachments'

export const dynamic = 'force-dynamic'

export async function GET(_req: NextRequest, { params }: { params: { name: string } }) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user

  const name = decodeURIComponent(params.name || '')
  if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) {
    return NextResponse.json({ error: 'Invalid file' }, { status: 400 })
  }

  const buf = await readLocalCsBetaFile(name)
  if (!buf) return NextResponse.json({ error: 'File not found' }, { status: 404 })

  const ext = name.split('.').pop()?.toLowerCase()
  const types: Record<string, string> = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    txt: 'text/plain',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  }

  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': types[ext || ''] || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${name.replace(/"/g, '')}"`,
      'Cache-Control': 'private, max-age=3600',
    },
  })
}
