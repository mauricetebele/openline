/**
 * ASIN stock probe via Nori (Grok Bot), which runs on an operator machine with a
 * residential IP — so it isn't blocked like the Vercel-side probe.
 *
 *   POST — ask Nori to probe competitor stock for an ASIN. Sends the Nori action
 *     'probe_asin_stock' with { action, requestId, asin }. Nori opens the ASIN's
 *     offers in a SEPARATE ANONYMOUS browser session (NOT the logged-in Amazon
 *     session it uses for other tasks) and reads each offer's units-left, then
 *     POSTs results to /api/nori/asin-stock. Returns { ok, requestId }.
 *
 *   GET ?asin=<ASIN> — latest probe request + parsed results for UI polling:
 *     { ok, request: { id, status, createdAt } | null, offers: [...] }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { sendNoriAction } from '@/lib/nori'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const DEDUPE_MS = 15 * 60_000 // reuse a pending request younger than this (Nori runs can take minutes)

function parseAsin(raw: string): string | null {
  const v = raw.trim()
  const m = v.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})/i) || v.match(/\b([A-Z0-9]{10})\b/)
  const asin = (m?.[1] ?? v).toUpperCase()
  return /^[A-Z0-9]{10}$/.test(asin) ? asin : null
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const asin = parseAsin(typeof body.asin === 'string' ? body.asin : '')
  if (!asin) return NextResponse.json({ ok: false, error: 'A valid 10-character ASIN is required' }, { status: 400 })

  // Reuse a still-pending request for the same ASIN so double-clicks don't fan out.
  const pending = await prisma.noriRequest.findFirst({
    where: { action: 'probe_asin_stock', orderId: asin, status: 'pending', createdAt: { gte: new Date(Date.now() - DEDUPE_MS) } },
    orderBy: { createdAt: 'desc' },
  })
  if (pending) return NextResponse.json({ ok: true, deduped: true, requestId: pending.id })

  const result = await sendNoriAction('probe_asin_stock', { asin })
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.httpStatus })
  return NextResponse.json({ ok: true, requestId: result.request?.id })
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const asin = parseAsin(req.nextUrl.searchParams.get('asin') ?? '')
  if (!asin) return NextResponse.json({ ok: false, error: 'asin is required' }, { status: 400 })

  const request = await prisma.noriRequest.findFirst({
    where: { action: 'probe_asin_stock', orderId: asin },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, result: true, createdAt: true, updatedAt: true },
  })
  if (!request) return NextResponse.json({ ok: true, request: null, offers: [] })

  // On success, `result` holds the JSON the bot posted: { offers: [...] }.
  let offers: unknown[] = []
  if (request.status === 'done' && request.result) {
    try {
      const parsed = JSON.parse(request.result)
      offers = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.offers) ? parsed.offers : [])
    } catch { /* non-JSON result (e.g. an error string) */ }
  }
  return NextResponse.json({
    ok: true,
    request: { id: request.id, status: request.status, createdAt: request.createdAt, updatedAt: request.updatedAt, error: request.status === 'error' ? request.result : null },
    offers,
  })
}
