/**
 * GET  /api/cs-beta/outbound?orderId=...  → resolve the buyer's masked relay
 *      address for an order (preview before sending).
 * POST /api/cs-beta/outbound  { orderId, subject?, body }  → send a new outbound
 *      buyer message by order number (reuses the Maximus mailbox + CS thread).
 * Internal CS only (ADMIN or MARKETPLACE_CS).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { resolveBuyerContact, startCsBetaOutbound } from '@/lib/cs-beta/start-outbound'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Internal staff who can view orders can message a buyer (the "Message Buyer"
// button lives on every Amazon order view, not just Maximus).
const OUTBOUND_ROLES = ['ADMIN', 'EMPLOYEE', 'MARKETPLACE_CS']
function canAccessCsBeta(user: { role: string; secondaryRoles?: string[] | null }): boolean {
  return [user.role, ...(user.secondaryRoles ?? [])].some(r => OUTBOUND_ROLES.includes(r))
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canAccessCsBeta(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const orderId = req.nextUrl.searchParams.get('orderId')?.trim()
  if (!orderId) return NextResponse.json({ error: 'orderId required' }, { status: 400 })

  const res = await resolveBuyerContact(orderId)
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({
    amazonOrderId: res.amazonOrderId,
    email: res.email,
    buyerName: res.buyerName,
    threadId: res.threadId,
    source: res.source,
  })
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canAccessCsBeta(user)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { orderId, subject, body } = (await req.json().catch(() => ({}))) as { orderId?: string; subject?: string; body?: string }
  if (!orderId?.trim()) return NextResponse.json({ error: 'orderId required' }, { status: 400 })
  if (!body?.trim()) return NextResponse.json({ error: 'Message text is required.' }, { status: 400 })

  const res = await startCsBetaOutbound({ orderInput: orderId, subject, body, reportedBy: user.email || user.dbId })
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status })
  return NextResponse.json({ ok: true, threadId: res.threadId, email: res.email, amazonOrderId: res.amazonOrderId })
}
