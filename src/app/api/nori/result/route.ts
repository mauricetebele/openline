/**
 * POST /api/nori/result — callback used by Nori (Grok Bot) to report the
 * outcome of a request created by POST /api/nori.
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (server-only secret). Listed in PUBLIC_PATHS in src/middleware.ts so it is
 * never redirected to /login; this route does its own Bearer auth.
 *
 * Body: { requestId: string, status: 'done' | 'error', result: string (≤ 10000 chars) }
 */
import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  requestId: z.string().min(1),
  status: z.enum(['done', 'error']),
  result: z.string().max(10000),
})

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** Constant-time comparison; hashing first guarantees equal-length buffers. */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b))
}

export async function POST(req: NextRequest) {
  const expected = process.env.NORI_RESULT_KEY?.trim()
  if (!expected) {
    return NextResponse.json({ error: 'NORI_RESULT_KEY is not configured on the server' }, { status: 500 })
  }

  const header = req.headers.get('authorization') ?? ''
  const match = /^Bearer\s+(.+)$/i.exec(header.trim())
  if (!match || !safeEqual(match[1].trim(), expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const { requestId, status, result } = parsed.data

  const existing = await prisma.noriRequest.findUnique({ where: { id: requestId }, select: { id: true } })
  if (!existing) {
    return NextResponse.json({ error: 'Request not found' }, { status: 404 })
  }

  const updated = await prisma.noriRequest.update({
    where: { id: requestId },
    data: { status, result },
  })

  return NextResponse.json({ ok: true, request: updated })
}
