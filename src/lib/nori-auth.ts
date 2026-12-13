/**
 * Bearer auth for Nori → app callbacks (NORI_RESULT_KEY), identical to the
 * check in /api/nori/result and /api/nori/chargebacks (constant-time compare).
 */
import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** Constant-time comparison; hashing first guarantees equal-length buffers. */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b))
}

/** Returns an error response when unauthorized, or null when the caller is Nori. */
export function checkNoriResultAuth(req: NextRequest): NextResponse | null {
  const expected = process.env.NORI_RESULT_KEY?.trim()
  if (!expected) {
    return NextResponse.json({ ok: false, error: 'NORI_RESULT_KEY is not configured on the server' }, { status: 500 })
  }
  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match || !safeEqual(match[1].trim(), expected)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  }
  return null
}
