/**
 * Bearer auth for Maximus → app CS Beta callbacks (MAXIMUS_CS_BETA_KEY).
 * Same constant-time compare pattern as Nori's NORI_RESULT_KEY.
 */
import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b))
}

/** Returns an error response when unauthorized, or null when the caller is Maximus. */
export function checkMaximusCsBetaAuth(req: NextRequest): NextResponse | null {
  const expected = process.env.MAXIMUS_CS_BETA_KEY?.trim()
  if (!expected) {
    return NextResponse.json({ ok: false, error: 'MAXIMUS_CS_BETA_KEY is not configured on the server' }, { status: 500 })
  }
  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match || !safeEqual(match[1].trim(), expected)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }
  return null
}
