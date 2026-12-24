/**
 * Web Push subscription registry.
 *  POST   { subscription } — save/refresh this browser's push subscription for me.
 *  DELETE { endpoint }     — drop a subscription (user turned alerts off / logout).
 * The subscription shape is the browser's PushSubscription.toJSON():
 *  { endpoint, keys: { p256dh, auth } }.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await req.json().catch(() => null)) as
    | { subscription?: PushSubscriptionJSON; endpoint?: string; keys?: { p256dh?: string; auth?: string } }
    | null
  const sub = (body?.subscription ?? body) as PushSubscriptionJSON | null
  const endpoint = sub?.endpoint
  const p256dh = sub?.keys?.p256dh
  const auth = sub?.keys?.auth
  if (!endpoint || !p256dh || !auth) {
    return NextResponse.json({ error: 'Invalid subscription' }, { status: 400 })
  }

  const userAgent = req.headers.get('user-agent')?.slice(0, 300) ?? null
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    update: { userId: me.dbId, p256dh, auth, userAgent },
    create: { userId: me.dbId, endpoint, p256dh, auth, userAgent },
  })
  return NextResponse.json({ ok: true })
}

export async function DELETE(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const body = (await req.json().catch(() => null)) as { endpoint?: string } | null
  if (!body?.endpoint) return NextResponse.json({ error: 'endpoint required' }, { status: 400 })
  await prisma.pushSubscription.deleteMany({ where: { endpoint: body.endpoint, userId: me.dbId } })
  return NextResponse.json({ ok: true })
}
