/**
 * POST /api/nori/chargebacks — Nori reports the Amazon chargebacks that
 * currently need a response. Creates / updates / resolves alerts of type
 * CHARGEBACK_NEEDING_RESPONSE in the shared `alerts` table (shown at /alerts).
 *
 * NOT behind user auth. Requires `Authorization: Bearer ${NORI_RESULT_KEY}`
 * (server-only secret). Listed in PUBLIC_PATHS in src/middleware.ts so it is
 * never redirected to /login; this route does its own Bearer auth.
 *
 * Body (list form — the posted list is the COMPLETE set needing a response):
 *   { chargebacks: [{ orderId, amount?, dueDate?, claimDate?, reason?, status? }] }
 * Body (single form — upsert only, nothing is auto-resolved):
 *   { orderId, amount?, dueDate?, claimDate?, reason?, status? }
 *
 * Behavior (keyed by metadata.orderId):
 *   - Unarchived alert exists       → update message/metadata if details changed (readAt untouched).
 *   - Only a user-archived alert    → leave it alone (respect dismiss).
 *   - No open/dismissed alert       → create a new alert.
 *   - List form only: open or dismissed alerts whose orderId is NOT in the list
 *     are marked resolved (metadata.resolvedAt / resolvedReason) and archived,
 *     so a later reappearance of the same orderId creates a fresh alert.
 */
import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const ALERT_TYPE = 'CHARGEBACK_NEEDING_RESPONSE'
const ALERT_TITLE = 'Chargeback Needing Response'

const optStr = z.string().trim().max(500).optional()

const chargebackSchema = z.object({
  orderId: z.string().trim().min(1).max(100),
  amount: z.union([z.string().trim().max(100), z.number().finite()]).optional(),
  dueDate: optStr,
  claimDate: optStr,
  reason: z.string().trim().max(2000).optional(),
  status: optStr,
})

const listSchema = z.object({ chargebacks: z.array(chargebackSchema).max(5000) })

type ChargebackInput = z.infer<typeof chargebackSchema>

interface ChargebackDetails {
  orderId: string
  amount?: string
  dueDate?: string
  claimDate?: string
  reason?: string
  status?: string
}

const DETAIL_KEYS = ['amount', 'dueDate', 'claimDate', 'reason', 'status'] as const

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

/** Constant-time comparison; hashing first guarantees equal-length buffers. */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b))
}

function normalize(c: ChargebackInput): ChargebackDetails {
  const out: ChargebackDetails = { orderId: c.orderId }
  if (c.amount !== undefined && c.amount !== '') out.amount = String(c.amount)
  for (const k of ['dueDate', 'claimDate', 'reason', 'status'] as const) {
    const v = c[k]
    if (v) out[k] = v
  }
  return out
}

/** "42" / 42 / "42.5" → "$42.00" / "$42.50"; anything else (e.g. "USD 42.00") is shown as-is. */
function formatAmount(amount: string): string {
  return /^\d+(\.\d+)?$/.test(amount) ? `$${Number(amount).toFixed(2)}` : amount
}

function buildMessage(d: ChargebackDetails): string {
  const parts = [`Order ${d.orderId}`]
  if (d.amount && d.dueDate) parts.push(`${formatAmount(d.amount)} due ${d.dueDate}`)
  else if (d.amount) parts.push(formatAmount(d.amount))
  else if (d.dueDate) parts.push(`Response due ${d.dueDate}`)
  if (d.reason) parts.push(`Reason: ${d.reason}`)
  if (d.status) parts.push(`Status: ${d.status}`)
  return parts.join(' — ')
}

type Meta = Record<string, unknown>

function asMeta(v: Prisma.JsonValue | null): Meta {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Meta) : {}
}

function detailsChanged(meta: Meta, d: ChargebackDetails): boolean {
  return DETAIL_KEYS.some(k => (meta[k] ?? undefined) !== d[k])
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

  // List form (complete set → auto-resolve missing) or single-item form (upsert only).
  let items: ChargebackInput[]
  let completeSet: boolean
  const asList = listSchema.safeParse(body)
  if (asList.success) {
    items = asList.data.chargebacks
    completeSet = true
  } else {
    const asSingle = chargebackSchema.safeParse(body)
    if (!asSingle.success) {
      return NextResponse.json({ error: 'Invalid body', issues: asList.error.issues }, { status: 400 })
    }
    items = [asSingle.data]
    completeSet = false
  }

  // De-dupe the posted list by orderId (last occurrence wins).
  const posted = new Map<string, ChargebackDetails>()
  for (const c of items) posted.set(c.orderId, normalize(c))

  const existing = await prisma.alert.findMany({
    where: { type: ALERT_TYPE },
    orderBy: { createdAt: 'desc' },
    select: { id: true, metadata: true, archivedAt: true },
  })

  // Per orderId: newest unarchived alert ("open"), and whether an archived-but-unresolved
  // alert exists ("dismissed" by the user while the chargeback is still active).
  const open = new Map<string, { id: string; meta: Meta }>()
  const dismissed = new Set<string>()
  for (const a of existing) {
    const meta = asMeta(a.metadata)
    const orderId = typeof meta.orderId === 'string' ? meta.orderId : null
    if (!orderId) continue
    if (a.archivedAt === null) {
      if (!open.has(orderId)) open.set(orderId, { id: a.id, meta })
    } else if (!meta.resolvedAt) {
      dismissed.add(orderId)
    }
  }

  let created = 0
  let updated = 0
  let unchanged = 0
  let skippedDismissed = 0
  let archived = 0
  const touched: string[] = []

  for (const d of Array.from(posted.values())) {
    const message = buildMessage(d)
    const cur = open.get(d.orderId)

    if (cur) {
      const wasResolved = Boolean(cur.meta.resolvedAt)
      if (!detailsChanged(cur.meta, d) && !wasResolved) {
        unchanged++
        touched.push(cur.id)
        continue
      }
      const meta: Meta = { ...cur.meta }
      delete meta.resolvedAt
      delete meta.resolvedReason
      for (const k of DETAIL_KEYS) {
        if (d[k] !== undefined) meta[k] = d[k]
        else delete meta[k]
      }
      await prisma.alert.update({
        where: { id: cur.id },
        data: { message, metadata: meta as Prisma.InputJsonObject },
      })
      updated++
      touched.push(cur.id)
      continue
    }

    if (dismissed.has(d.orderId)) {
      skippedDismissed++
      continue
    }

    const row = await prisma.alert.create({
      data: {
        type: ALERT_TYPE,
        title: ALERT_TITLE,
        message,
        metadata: { ...d, source: 'nori' } as Prisma.InputJsonObject,
      },
      select: { id: true },
    })
    created++
    touched.push(row.id)
  }

  // Resolve alerts for chargebacks no longer in the complete list.
  if (completeSet) {
    const now = new Date()
    const resolvedAt = now.toISOString()
    for (const a of existing) {
      const meta = asMeta(a.metadata)
      const orderId = typeof meta.orderId === 'string' ? meta.orderId : null
      if (!orderId || posted.has(orderId) || meta.resolvedAt) continue
      await prisma.alert.update({
        where: { id: a.id },
        data: {
          archivedAt: a.archivedAt ?? now,
          metadata: { ...meta, resolvedAt, resolvedReason: 'no_longer_needs_response' } as Prisma.InputJsonObject,
        },
      })
      if (a.archivedAt === null) archived++
    }
  }

  const alerts = touched.length
    ? await prisma.alert.findMany({ where: { id: { in: touched } }, orderBy: { createdAt: 'desc' } })
    : []

  return NextResponse.json({
    ok: true,
    mode: completeSet ? 'list' : 'single',
    received: posted.size,
    created,
    updated,
    unchanged,
    skippedDismissed,
    archived,
    alerts,
  })
}
