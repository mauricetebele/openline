/**
 * POST /api/nori/feedback — Nori reports Amazon Seller Central buyer feedback.
 * Ratings 1-3★ become alerts of type NEGATIVE_FEEDBACK in the shared `alerts`
 * table (shown at /alerts); 4-5★ items are ignored (counted in skippedRating).
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (server-only secret, checked by checkNoriResultAuth). Listed in PUBLIC_PATHS
 * in src/middleware.ts so it is never redirected to /login.
 *
 * Body (any of):
 *   { feedback: [{ orderId, rating, feedbackDate?, comment?, amazonNote? }] }
 *   { items:    [{ orderId, rating, feedbackDate?, comment?, amazonNote? }] }
 *   { orderId, rating, feedbackDate?, comment?, amazonNote? }
 * `rating` is an integer 1-5 (numeric strings like "2" are accepted).
 * The posted items are NOT a complete set: alerts for orderIds absent from the
 * post are never archived/resolved.
 *
 * Behavior (keyed by metadata.orderId, posted list de-duped, last wins):
 *   - Unarchived alert exists    → update message/metadata if details changed (readAt untouched).
 *   - Only an archived alert     → user dismissed it; leave it alone (skippedDismissed).
 *   - No alert for the orderId   → create a new alert.
 *
 * Response: { ok, received, created, updated, unchanged, skippedDismissed, skippedRating }
 *   received = number of distinct orderIds posted (before rating filtering).
 */
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { checkNoriResultAuth } from '@/lib/nori-auth'

export const dynamic = 'force-dynamic'

const ALERT_TYPE = 'NEGATIVE_FEEDBACK'
const ALERT_TITLE = 'Negative Feedback'
const MAX_NEGATIVE_RATING = 3

const optStr = z.string().trim().max(500).optional()

const feedbackSchema = z.object({
  orderId: z.string().trim().min(1).max(100),
  // Number or numeric string ("2"); must be an integer 1-5.
  rating: z
    .union([z.number(), z.string().trim().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(5)),
  feedbackDate: optStr,
  comment: z.string().trim().max(5000).optional(),
  amazonNote: z.string().trim().max(2000).optional(),
})

const feedbackListSchema = z.object({ feedback: z.array(feedbackSchema).max(5000) })
const itemsListSchema = z.object({ items: z.array(feedbackSchema).max(5000) })

type FeedbackInput = z.infer<typeof feedbackSchema>

interface FeedbackDetails {
  orderId: string
  rating: number
  feedbackDate?: string
  comment?: string
  amazonNote?: string
}

const DETAIL_KEYS = ['rating', 'feedbackDate', 'comment', 'amazonNote'] as const

function normalize(f: FeedbackInput): FeedbackDetails {
  const out: FeedbackDetails = { orderId: f.orderId, rating: f.rating }
  for (const k of ['feedbackDate', 'comment', 'amazonNote'] as const) {
    const v = f[k]
    if (v) out[k] = v
  }
  return out
}

function buildMessage(d: FeedbackDetails): string {
  const parts = [`Order ${d.orderId}`, `${d.rating}★`]
  if (d.feedbackDate) parts.push(d.feedbackDate)
  if (d.comment) parts.push(`"${d.comment}"`)
  if (d.amazonNote) parts.push(`Amazon: ${d.amazonNote}`)
  return parts.join(' — ')
}

type Meta = Record<string, unknown>

function asMeta(v: Prisma.JsonValue | null): Meta {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Meta) : {}
}

function detailsChanged(meta: Meta, d: FeedbackDetails): boolean {
  return DETAIL_KEYS.some(k => (meta[k] ?? undefined) !== d[k])
}

function parseItems(body: unknown): { items: FeedbackInput[] } | { error: z.ZodIssue[] } {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if ('feedback' in body) {
      const r = feedbackListSchema.safeParse(body)
      return r.success ? { items: r.data.feedback } : { error: r.error.issues }
    }
    if ('items' in body) {
      const r = itemsListSchema.safeParse(body)
      return r.success ? { items: r.data.items } : { error: r.error.issues }
    }
  }
  const r = feedbackSchema.safeParse(body)
  return r.success ? { items: [r.data] } : { error: r.error.issues }
}

export async function POST(req: NextRequest) {
  const authError = checkNoriResultAuth(req)
  if (authError) return authError

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = parseItems(body)
  if ('error' in parsed) {
    return NextResponse.json({ ok: false, error: 'Invalid body', issues: parsed.error }, { status: 400 })
  }

  // De-dupe the posted list by orderId (last occurrence wins).
  const posted = new Map<string, FeedbackDetails>()
  for (const f of parsed.items) posted.set(f.orderId, normalize(f))

  let skippedRating = 0
  const negative: FeedbackDetails[] = []
  for (const d of Array.from(posted.values())) {
    if (d.rating > MAX_NEGATIVE_RATING) skippedRating++
    else negative.push(d)
  }

  const open = new Map<string, { id: string; meta: Meta }>()
  const dismissed = new Set<string>()
  if (negative.length) {
    const existing = await prisma.alert.findMany({
      where: { type: ALERT_TYPE },
      orderBy: { createdAt: 'desc' },
      select: { id: true, metadata: true, archivedAt: true },
    })
    // Per orderId: newest unarchived alert ("open"), and whether an archived
    // (user-dismissed) alert exists.
    for (const a of existing) {
      const meta = asMeta(a.metadata)
      const orderId = typeof meta.orderId === 'string' ? meta.orderId : null
      if (!orderId) continue
      if (a.archivedAt === null) {
        if (!open.has(orderId)) open.set(orderId, { id: a.id, meta })
      } else {
        dismissed.add(orderId)
      }
    }
  }

  let created = 0
  let updated = 0
  let unchanged = 0
  let skippedDismissed = 0

  for (const d of negative) {
    const cur = open.get(d.orderId)

    if (cur) {
      if (!detailsChanged(cur.meta, d)) {
        unchanged++
        continue
      }
      const meta: Meta = { ...cur.meta }
      for (const k of DETAIL_KEYS) {
        if (d[k] !== undefined) meta[k] = d[k]
        else delete meta[k]
      }
      await prisma.alert.update({
        where: { id: cur.id },
        data: { message: buildMessage(d), metadata: meta as Prisma.InputJsonObject },
      })
      updated++
      continue
    }

    if (dismissed.has(d.orderId)) {
      skippedDismissed++
      continue
    }

    await prisma.alert.create({
      data: {
        type: ALERT_TYPE,
        title: ALERT_TITLE,
        message: buildMessage(d),
        metadata: { ...d, source: 'nori' } as Prisma.InputJsonObject,
      },
    })
    created++
  }

  return NextResponse.json({
    ok: true,
    received: posted.size,
    created,
    updated,
    unchanged,
    skippedDismissed,
    skippedRating,
  })
}
