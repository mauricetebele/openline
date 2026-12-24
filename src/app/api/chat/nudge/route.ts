/**
 * POST /api/chat/nudge  { toUserId }
 * "Request Immediate Attention" — posts a NUDGE-kind message. The target's chat
 * widget detects the unread NUDGE on its next poll and flips into alert mode
 * (an aggressive, hard-to-miss on-screen alarm) until they open the thread.
 *
 * If the target is OFFLINE (not seen recently), we also reach them off-site:
 * Web Push to every device they enabled, and — only if push didn't land — an
 * email fallback. This makes the nudge arrive even when they're away from the app.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/get-auth-user'
import { prisma } from '@/lib/prisma'
import { canChat, getOrCreateConversation, PRESENCE_WINDOW_MS } from '@/lib/chat'
import { sendPushToUser } from '@/lib/push'
import { resend } from '@/lib/resend'

export const dynamic = 'force-dynamic'

async function alertAwayUser(target: { id: string; name: string | null; email: string | null }, fromName: string) {
  const title = `🚨 ${fromName} needs you`
  const body = `${fromName} is requesting your immediate attention in Open Line chat.`
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.openline.us'

  let delivered = 0
  try {
    const res = await sendPushToUser(target.id, { title, body, url: appUrl, tag: 'olm-nudge', requireInteraction: true })
    delivered = res.sent
  } catch { /* fall through to email */ }

  // Email only when push didn't reach any device (no subscription / failed / unconfigured).
  if (delivered === 0 && target.email) {
    try {
      await resend.emails.send({
        from: 'Open Line Mobility <maurice@openline.us>',
        to: target.email,
        subject: `🚨 ${fromName} is requesting your immediate attention`,
        html: `<div style="font-family:system-ui,sans-serif;font-size:15px;color:#111">
          <p><strong>${fromName}</strong> is requesting your immediate attention in Open Line chat.</p>
          <p><a href="${appUrl}" style="display:inline-block;background:#146eb4;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open Open Line</a></p>
          <p style="color:#666;font-size:12px">You're receiving this because you were away from the app when the request was sent.</p>
        </div>`,
      })
    } catch { /* best-effort */ }
  }
}

export async function POST(req: NextRequest) {
  const me = await getAuthUser()
  if (!me) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!canChat(me)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const { toUserId } = await req.json().catch(() => ({})) as { toUserId?: string }
  if (!toUserId) return NextResponse.json({ error: 'toUserId required' }, { status: 400 })
  if (toUserId === me.dbId) return NextResponse.json({ error: 'Cannot nudge yourself' }, { status: 400 })

  const target = await prisma.user.findUnique({
    where: { id: toUserId },
    select: { id: true, name: true, email: true, lastSeenAt: true },
  })
  if (!target) return NextResponse.json({ error: 'Recipient not found' }, { status: 404 })

  const conversationId = await getOrCreateConversation(me.dbId, toUserId)
  const msg = await prisma.chatMessage.create({
    data: { conversationId, senderId: me.dbId, kind: 'NUDGE', body: `🚨 ${me.name} is requesting your immediate attention.` },
  })
  await prisma.chatConversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } })

  // Reach them off-site when they're not actively on the app right now.
  const online = !!target.lastSeenAt && Date.now() - target.lastSeenAt.getTime() < PRESENCE_WINDOW_MS
  if (!online) await alertAwayUser(target, me.name ?? 'A teammate')

  return NextResponse.json({ ok: true, id: msg.id, awayAlerted: !online })
}
