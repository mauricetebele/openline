/**
 * GET /api/desktop/download?platform=win|mac
 * Redirects to the latest installer stored in Vercel Blob under the "desktop/"
 * prefix (published by the desktop build CI): Windows .exe or macOS .dmg.
 * Defaults to Windows. Returns 404 until that platform's installer has been
 * published, so the Settings button can show a hint.
 */
import { NextRequest, NextResponse } from 'next/server'
import { list } from '@vercel/blob'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const platform = req.nextUrl.searchParams.get('platform') === 'mac' ? 'mac' : 'win'
  const ext = platform === 'mac' ? '.dmg' : '.exe'
  try {
    const { blobs } = await list({ prefix: 'desktop/' })
    const latest = blobs
      .filter(b => b.pathname.toLowerCase().endsWith(ext))
      .sort((a, b) => (new Date(a.uploadedAt).getTime() < new Date(b.uploadedAt).getTime() ? 1 : -1))[0]
    if (!latest) return NextResponse.json({ error: 'Installer not published yet' }, { status: 404 })
    return NextResponse.redirect(latest.url, 302)
  } catch {
    return NextResponse.json({ error: 'Download temporarily unavailable' }, { status: 500 })
  }
}
