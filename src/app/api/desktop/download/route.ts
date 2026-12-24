/**
 * GET /api/desktop/download
 * Redirects to the latest Windows installer stored in Vercel Blob under the
 * "desktop/" prefix (published by the desktop build CI). Returns 404 until the
 * first installer has been published, so the Settings button can show a hint.
 */
import { NextResponse } from 'next/server'
import { list } from '@vercel/blob'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const { blobs } = await list({ prefix: 'desktop/' })
    const exe = blobs
      .filter(b => b.pathname.toLowerCase().endsWith('.exe'))
      .sort((a, b) => (new Date(a.uploadedAt).getTime() < new Date(b.uploadedAt).getTime() ? 1 : -1))[0]
    if (!exe) return NextResponse.json({ error: 'Installer not published yet' }, { status: 404 })
    return NextResponse.redirect(exe.url, 302)
  } catch {
    return NextResponse.json({ error: 'Download temporarily unavailable' }, { status: 500 })
  }
}
