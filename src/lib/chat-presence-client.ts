'use client'
/**
 * Client heartbeat for server-side chat Web Push suppression.
 * While Team Chat is open and the document is visible, ping
 * POST /api/chat/presence { active: true }. Clear immediately on hide,
 * pagehide, widget close, or unmount so notifications resume at once.
 */
import { useEffect } from 'react'

/** Must stay well under the server's 20s chatActiveAt freshness window. */
const CHAT_ACTIVE_HEARTBEAT_MS = 10_000

const PRESENCE_URL = '/api/chat/presence'

export function reportChatPresence(active: boolean, opts?: { beacon?: boolean }): void {
  if (typeof window === 'undefined') return
  const body = JSON.stringify({ active })

  if (!active && opts?.beacon !== false) {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([body], { type: 'application/json' })
        if (navigator.sendBeacon(PRESENCE_URL, blob)) return
      }
    } catch { /* fall through to keepalive fetch */ }
    fetch(PRESENCE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => {})
    return
  }

  fetch(PRESENCE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    credentials: 'same-origin',
    cache: 'no-store',
  }).catch(() => {})
}

/**
 * Keep User.chatActiveAt fresh while `enabled` (chat UI open). Clears on
 * disable, hide, pagehide, and unmount.
 */
export function useChatActivePresence(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      reportChatPresence(false)
      return
    }

    const sync = () => {
      if (document.visibilityState === 'visible') reportChatPresence(true)
      else reportChatPresence(false, { beacon: true })
    }

    sync()
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') reportChatPresence(true)
    }, CHAT_ACTIVE_HEARTBEAT_MS)

    const onHide = () => reportChatPresence(false, { beacon: true })
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pagehide', onHide)

    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pagehide', onHide)
      reportChatPresence(false, { beacon: true })
    }
  }, [enabled])
}
