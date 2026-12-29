/**
 * POST /api/cs-beta/[id]/takeover   { active: boolean, note?: string }
 *
 * ADMIN only. Enables or disables an admin takeover of the thread's BUYER
 * (by buyerAlias), covering the current thread and any future messages from the
 * same buyer. While active, non-admins cannot respond on that buyer's threads.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { isAuthUser, requireCsBetaAlertsAdmin } from '@/lib/cs-beta/admin'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  active: z.boolean(),
  note: z.string().trim().max(2000).optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await requireCsBetaAlertsAdmin() // ADMIN only
  if (!isAuthUser(user)) return user

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  const { active, note } = parsed.data

  const thread = await prisma.csBetaThread.findUnique({
    where: { id: params.id },
    select: { buyerAlias: true },
  })
  if (!thread) return NextResponse.json({ error: 'Thread not found' }, { status: 404 })

  const label = user.name || user.email || 'Admin'

  const row = await prisma.csBetaBuyerTakeover.upsert({
    where: { buyerAlias: thread.buyerAlias },
    create: {
      buyerAlias: thread.buyerAlias,
      active,
      takenOverById: user.dbId,
      takenOverByLabel: label,
      note: note ?? null,
      ...(active ? {} : { releasedAt: new Date(), releasedByLabel: label }),
    },
    update: active
      ? { active: true, takenOverById: user.dbId, takenOverByLabel: label, takenOverAt: new Date(), releasedAt: null, releasedByLabel: null, note: note ?? null }
      : { active: false, releasedAt: new Date(), releasedByLabel: label },
  })

  return NextResponse.json({
    ok: true,
    adminOnly: row.active,
    buyerAlias: row.buyerAlias,
    takenOverByLabel: row.active ? row.takenOverByLabel : null,
  })
}
