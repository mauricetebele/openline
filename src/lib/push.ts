/**
 * Web Push delivery. Sends a push to every PushSubscription a user has registered
 * (one per browser/device that enabled alerts). Used to reach a user with a chat
 * NUDGE when they're away from the site (backgrounded tab, closed browser, phone).
 *
 * No-op (skipped) until the VAPID env vars are set, so the app runs fine without
 * push configured — callers fall back to email. Stale endpoints (404/410 from the
 * push service = subscription gone) are pruned automatically.
 */
import webpush from 'web-push'
import { prisma } from '@/lib/prisma'

let configured = false
function ensureConfigured(): boolean {
  if (configured) return true
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  const priv = process.env.VAPID_PRIVATE_KEY
  if (!pub || !priv) return false
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:maurice@openline.us', pub, priv)
  configured = true
  return true
}

/** Whether Web Push is configured (VAPID keys present). */
export function pushConfigured(): boolean {
  return !!(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY)
}

export interface PushPayload {
  title: string
  body: string
  url?: string
  tag?: string
  requireInteraction?: boolean
  kind?: 'chat' | 'nudge'
  conversationId?: string
}

export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<{ sent: number; failed: number; skipped?: boolean }> {
  if (!ensureConfigured()) return { sent: 0, failed: 0, skipped: true }
  const subs = await prisma.pushSubscription.findMany({ where: { userId } })
  if (!subs.length) return { sent: 0, failed: 0 }

  const body = JSON.stringify(payload)
  let sent = 0
  let failed = 0
  const stale: string[] = []

  await Promise.all(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body)
        sent++
      } catch (e) {
        failed++
        const code = (e as { statusCode?: number })?.statusCode
        if (code === 404 || code === 410) stale.push(s.endpoint)
      }
    }),
  )

  if (stale.length) {
    await prisma.pushSubscription.deleteMany({ where: { endpoint: { in: stale } } }).catch(() => {})
  }
  return { sent, failed }
}
