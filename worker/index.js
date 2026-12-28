// Custom service-worker code bundled into the generated PWA service worker by
// @ducanh2912/next-pwa (customWorkerDir defaults to "worker"). Adds Web Push so
// an internal user still gets a "Request Immediate Attention" nudge when the tab
// is backgrounded or the browser is closed. Keep this side-effect-only (event
// listeners); do not import app code here — it runs in the SW global scope.
// Chat-open suppression is server-side (User.chatActiveAt): any push that
// arrives here must call showNotification so iOS Safari stays compliant with
// userVisibleOnly: true.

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

  event.waitUntil(self.registration.showNotification(title, options))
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
