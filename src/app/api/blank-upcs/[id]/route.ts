/**
 * PATCH /api/blank-upcs/[id]  { action: 'void', reason? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { voidBlankUpc } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

const schema = z.object({
  action: z.literal('void'),
  reason: z.string().max(500).optional().nullable(),
})

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const result = await voidBlankUpc(params.id, actorFromUser(auth.user), parsed.data.reason)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true, upc: result.upc })
}
