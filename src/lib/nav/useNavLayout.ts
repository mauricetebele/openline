'use client'
import { useEffect, useState } from 'react'
import { parseNavLayout, type AnyNavLayout } from './navLayout'

const CACHE_KEY = 'ol:navLayout:v1'
const CHANGE_EVENT = 'nav-layout-changed'

/** Notify mounted TopNavs (same tab) and update the local cache after save/reset. */
export function broadcastNavLayout(layout: AnyNavLayout | null) {
  try {
    if (layout) localStorage.setItem(CACHE_KEY, JSON.stringify(layout))
    else localStorage.removeItem(CACHE_KEY)
  } catch { /* storage unavailable */ }
  window.dispatchEvent(new CustomEvent<AnyNavLayout | null>(CHANGE_EVENT, { detail: layout }))
}

/**
 * Saved nav layout override, or null for the default nav.
 * Starts as null (default) so SSR/hydration match, then applies the last
 * cached layout immediately and refreshes from the server.
 */
export function useNavLayout(): AnyNavLayout | null {
  const [layout, setLayout] = useState<AnyNavLayout | null>(null)

  useEffect(() => {
    let cancelled = false
    try {
      const cached = localStorage.getItem(CACHE_KEY)
      if (cached) setLayout(parseNavLayout(JSON.parse(cached)))
    } catch { /* ignore */ }

    fetch('/api/nav-layout')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (cancelled || !d) return
        const next = parseNavLayout(d.layout)
        setLayout(next)
        try {
          if (next) localStorage.setItem(CACHE_KEY, JSON.stringify(next))
          else localStorage.removeItem(CACHE_KEY)
        } catch { /* ignore */ }
      })
      .catch(() => {})

    function onChange(e: Event) {
      setLayout(parseNavLayout((e as CustomEvent).detail))
    }
    window.addEventListener(CHANGE_EVENT, onChange)
    return () => {
      cancelled = true
      window.removeEventListener(CHANGE_EVENT, onChange)
    }
  }, [])

  return layout
}
