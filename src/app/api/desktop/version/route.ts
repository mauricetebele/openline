/**
 * GET /api/desktop/version?platform=win|mac
 * Reports the latest published installer version (parsed from the Blob filename)
 * and its download URL, so the desktop app's "Check for Updates" can compare
 * against its own version and download the newer installer.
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
    if (!latest) return NextResponse.json({ version: null, url: null })
    const m = latest.pathname.match(/(\d+\.\d+\.\d+)/)
    return NextResponse.json({ version: m ? m[1] : null, url: latest.url })
  } catch {
    return NextResponse.json({ version: null, url: null }, { status: 500 })
  }
}
