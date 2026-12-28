/**
 * POST /api/chat/presence  { active: true | false }
 * Heartbeat while Team Chat is open and visible (`active: true` sets
 * User.chatActiveAt). `active: false` clears it so chat Web Push resumes
 * as soon as the user backgrounds the app, locks the phone, or leaves chat.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { canChat } from '@/lib/chat'
import { setChatActive } from '@/lib/chat-active'

export const dynamic = 'force-dynamic'

async function readActiveFlag(req: NextRequest): Promise<boolean | null> {
  const raw = await req.text().catch(() => '')
  if (!raw.trim()) return null
  try {
    const body = JSON.parse(raw) as { active?: unknown }
    return typeof body.active === 'boolean' ? body.active : null
  } catch {
    return null
  }
}

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const active = await readActiveFlag(req)
  if (active === null) {
    return NextResponse.json({ error: 'active must be a boolean' }, { status: 400 })
  }

  const chatActiveAt = await setChatActive(me.dbId, active)
  return NextResponse.json({
    ok: true,
    active,
    chatActiveAt: chatActiveAt?.toISOString() ?? null,
  })
}
