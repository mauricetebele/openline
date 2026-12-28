// Custom service-worker code bundled into the generated PWA service worker by
// @ducanh2912/next-pwa (customWorkerDir defaults to "worker"). Adds Web Push so
// an internal user still gets a "Request Immediate Attention" nudge when the tab
// is backgrounded or the browser is closed. Keep this side-effect-only (event
// listeners); do not import app code here — it runs in the SW global scope.
// Chat-visibility tracking + suppression mirrors src/lib/chat-push-suppress.ts.

const chatVisibilityByClient = new Map()

function isChatPush(data) {
  if (data && data.kind === 'chat') return true
  return !!(data && typeof data.tag === 'string' && data.tag.indexOf('olm-chat-') === 0)
}

function isNudgePush(data) {
  if (!data) return false
  if (data.kind === 'nudge') return true
  return data.tag === 'olm-nudge'
}

function isDedicatedChatPath(url) {
  try {
    const path = new URL(url).pathname
    return path === '/chat' || path.indexOf('/chat/') === 0 || path === '/m/chat' || path.indexOf('/m/chat/') === 0
  } catch {
    return false
  }
}

function shouldSuppressChatNotification(data, clients) {
  if (!isChatPush(data) || isNudgePush(data)) return false
  for (const client of clients) {
    if (client.visibilityState !== 'visible') continue
    const tracked = chatVisibilityByClient.get(client.id)
    if (tracked && tracked.open) {
      const pushConvo = data.conversationId
      const openConvo = tracked.conversationId
      if (pushConvo && openConvo) {
        if (openConvo === pushConvo || tracked.open) return true
      }
      return true
    }
    if (isDedicatedChatPath(client.url)) return true
  }
  return false
}

self.addEventListener('message', (event) => {
  const data = event.data || {}
  if (data.type !== 'CHAT_VISIBILITY') return
  const clientId = event.source && event.source.id
  if (!clientId) return
  chatVisibilityByClient.set(clientId, {
    open: !!data.open,
    conversationId: data.conversationId || null,
  })
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }

  const title = data.title || 'Open Line'
  const options = {
    body: data.body || '',
    icon: data.icon || '/icons/icon-192x192.png',
    badge: data.badge || '/icons/icon-192x192.png',
    tag: data.tag || 'olm-nudge',
    renotify: true,
    requireInteraction: data.requireInteraction !== false, // nudges stay until acted on
    vibrate: [200, 100, 200, 100, 400],
    data: { url: data.url || '/' },
  }

  event.waitUntil((async () => {
    if (isChatPush(data) && !isNudgePush(data)) {
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      if (shouldSuppressChatNotification(data, clients)) return
    }
    await self.registration.showNotification(title, options)
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of all) {
        // Reuse an already-open app window.
        if ('focus' in client) {
          await client.focus()
          if ('navigate' in client && url) client.navigate(url).catch(() => {})
          return
        }
      }
      if (self.clients.openWindow) await self.clients.openWindow(url)
    })(),
  )
})
