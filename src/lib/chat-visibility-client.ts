/**
 * Tell the service worker whether this window currently has chat open, so
 * incoming chat Web Push can be suppressed while the user is already looking.
 */
export function postChatVisibility(open: boolean, conversationId?: string | null): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const payload = {
    type: 'CHAT_VISIBILITY' as const,
    open,
    conversationId: conversationId ?? null,
  }
  const send = (worker: ServiceWorker | null | undefined) => {
    try { worker?.postMessage(payload) } catch { /* SW not ready */ }
  }
  send(navigator.serviceWorker.controller)
  if (!navigator.serviceWorker.controller) {
    navigator.serviceWorker.ready.then(reg => send(reg.active)).catch(() => {})
  }
}
