/**
 * Top nav layout override (Settings → Top Nav Management).
 *
 *   GET    → { layout: NavLayout | null, updatedAt }   (any signed-in user; TopNav reads it)
 *   PUT    { layout } → save override                   (ADMIN only)
 *   DELETE → remove override, nav reverts to default    (ADMIN only)
 *
 * Storage: no schema change. The layout JSON lives in its own row of the
 * existing `store_settings` table (id = 'top_nav_layout'), in the nullable TEXT
 * column `logoBase64`. Every other reader of StoreSettings looks up the
 * 'singleton' row by id, so this extra row is invisible to them.
 */
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getAuthUser } from '@/lib/get-auth-user'
import { requireAdmin } from '@/lib/auth-helpers'
import { logAuditEvent } from '@/lib/audit'
import { navLayoutSchema, parseNavLayout } from '@/lib/nav/navLayout'

export const dynamic = 'force-dynamic'

const ROW_ID = 'top_nav_layout'
const MAX_BYTES = 100_000

async function readLayout() {
  const row = await prisma.storeSettings.findUnique({
    where: { id: ROW_ID },
    select: { logoBase64: true, updatedAt: true },
  })
  if (!row?.logoBase64) return { layout: null, updatedAt: null }
  let json: unknown = null
  try { json = JSON.parse(row.logoBase64) } catch { /* corrupt → treat as default */ }
  return { layout: parseNavLayout(json), updatedAt: row.updatedAt }
}

export async function GET() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json(await readLayout())
}

export async function PUT(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  let body: unknown
  try { body = await req.json() } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = navLayoutSchema.safeParse((body as { layout?: unknown } | null)?.layout)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid layout', details: parsed.error.flatten() }, { status: 400 })
  }
  const json = JSON.stringify(parsed.data)
  if (json.length > MAX_BYTES) {
    return NextResponse.json({ error: 'Layout is too large' }, { status: 400 })
  }

  const before = await readLayout()
  const row = await prisma.storeSettings.upsert({
    where: { id: ROW_ID },
    create: { id: ROW_ID, logoBase64: json },
    update: { logoBase64: json },
    select: { updatedAt: true },
  })

  await logAuditEvent({
    entityType: 'navLayout',
    entityId: ROW_ID,
    action: 'nav_layout_saved',
    before: before.layout ?? undefined,
    after: parsed.data,
    actorId: user.dbId,
    actorLabel: user.name || user.email,
  }).catch(() => {})

  return NextResponse.json({ layout: parsed.data, updatedAt: row.updatedAt })
}

export async function DELETE() {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const adminErr = requireAdmin(user)
  if (adminErr) return adminErr

  const before = await readLayout()
  await prisma.storeSettings.deleteMany({ where: { id: ROW_ID } })

  if (before.layout) {
    await logAuditEvent({
      entityType: 'navLayout',
      entityId: ROW_ID,
      action: 'nav_layout_reset',
      before: before.layout,
      actorId: user.dbId,
      actorLabel: user.name || user.email,
    }).catch(() => {})
  }

  return NextResponse.json({ layout: null, updatedAt: null })
}
