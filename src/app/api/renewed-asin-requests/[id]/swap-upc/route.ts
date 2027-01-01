/**
 * POST /api/renewed-asin-requests/[id]/swap-upc
 * Body: { upcId?: string } — omit upcId to take the next available UPC.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { actorFromUser, requireRenewedAsinUser } from '@/lib/renewed-asin-requests/http'
import { latestNoriJobForRequest, serializeRequest, swapRequestUpc } from '@/lib/renewed-asin-requests/store'

export const dynamic = 'force-dynamic'

const schema = z.object({
  upcId: z.string().min(1).optional(),
})

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireRenewedAsinUser()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => ({}))
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body', issues: parsed.error.issues }, { status: 400 })
  }

  const result = await swapRequestUpc(params.id, actorFromUser(auth.user), parsed.data.upcId)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  const noriJob = await latestNoriJobForRequest(params.id)
  return NextResponse.json({ request: serializeRequest(result.request), noriJob })
}
