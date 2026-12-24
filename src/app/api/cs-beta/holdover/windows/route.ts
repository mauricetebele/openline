/**
 * POST /api/cs-beta/holdover/windows — add a one-off holiday holdover window.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isAuthUser, requireCsBetaAdmin } from '@/lib/cs-beta/admin'
import { addHoldoverCustomWindow, loadHoldoverConfig } from '@/lib/cs-beta/holdover-store'

export const dynamic = 'force-dynamic'

const bodySchema = z.object({
  label: z.string().trim().min(1).max(120),
  startsAt: z.string().min(1),
  endsAt: z.string().min(1),
})

export async function POST(req: NextRequest) {
  const user = await requireCsBetaAdmin()
  if (!isAuthUser(user)) return user
  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }
  const startsAt = new Date(parsed.data.startsAt)
  const endsAt = new Date(parsed.data.endsAt)
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) {
    return NextResponse.json({ error: 'startsAt and endsAt must be ISO timestamps.' }, { status: 400 })
  }
  if (endsAt.getTime() <= startsAt.getTime()) {
    return NextResponse.json({ error: 'The window end must be after the start.' }, { status: 400 })
  }
  const window = await addHoldoverCustomWindow({ label: parsed.data.label, startsAt, endsAt })
  const config = await loadHoldoverConfig()
  return NextResponse.json({ ok: true, window, customWindows: config.customWindows })
}
