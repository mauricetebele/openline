/**
 * Browser-side Web Push enrollment. The PWA service worker is already registered
 * by next-pwa; here we ask for notification permission, subscribe via PushManager
 * with our VAPID public key, and POST the subscription to the server so it can
 * reach this device with a nudge when the user is away.
 */
export type PushState = 'enabled' | 'denied' | 'unsupported' | 'noconfig' | 'prompt' | 'error'

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const arr = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i)
  return arr
}

function supported(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window
}

/** Current state without prompting — for deciding whether to show the enable CTA. */
export function currentPushState(): PushState {
  if (!process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) return 'noconfig'
  if (!supported()) return 'unsupported'
  if (Notification.permission === 'granted') return 'enabled'
  if (Notification.permission === 'denied') return 'denied'
  return 'prompt'
}

/**
 * Subscribe this browser to push. If permission is already granted this runs
 * silently (no prompt) and just (re)registers the subscription — safe to call on
 * mount to keep the server copy fresh after a SW update.
 */
export async function enablePush(): Promise<PushState> {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
  if (!key) return 'noconfig'
  if (!supported()) return 'unsupported'
  try {
    const perm = await Notification.requestPermission()
    if (perm === 'denied') return 'denied'
    if (perm !== 'granted') return 'prompt'
    const reg = await navigator.serviceWorker.ready
    let sub = await reg.pushManager.getSubscription()
    if (!sub) {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) as unknown as BufferSource })
    }
    const r = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscription: sub.toJSON() }),
    })
    return r.ok ? 'enabled' : 'error'
  } catch {
    return 'error'
  }
}
