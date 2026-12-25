'use client'
/**
 * Fires a lightweight page-view beacon to /api/activity/track on every route
 * change, feeding the admin "User Activity" monitor. Mounted once per surface
 * (web in AppShell, mobile in the /m layout). Renders nothing.
 */
import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'

export default function ActivityTracker({ surface = 'web' }: { surface?: 'web' | 'mobile' }) {
  const pathname = usePathname()
  const last = useRef<string | null>(null)

  useEffect(() => {
    if (!pathname || pathname === last.current) return
    last.current = pathname
    // Let the new page set document.title first, then beacon it.
    const id = window.setTimeout(() => {
      try {
        fetch('/api/activity/track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: pathname, label: document.title || undefined, surface }),
          keepalive: true,
        }).catch(() => {})
      } catch { /* */ }
    }, 150)
    return () => clearTimeout(id)
  }, [pathname, surface])

  return null
}
