'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Bell, ChevronLeft, Settings, Sparkles } from 'lucide-react'
import CsBetaManager from '@/components/CsBetaManager'
import { AuthProvider } from '@/context/AuthContext'

export default function MobileCsBeta({ isAdmin }: { isAdmin: boolean }) {
  const [alertCount, setAlertCount] = useState(0)

  useEffect(() => {
    if (!isAdmin) return
    function load() {
      fetch('/api/cs-beta/alerts/unarchived-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.count !== undefined) setAlertCount(d.count) })
        .catch(() => {})
    }
    load()
    const interval = setInterval(load, 60_000)
    window.addEventListener('cs-beta-alerts-changed', load)
    return () => {
      clearInterval(interval)
      window.removeEventListener('cs-beta-alerts-changed', load)
    }
  }, [isAdmin])

  return (
    <AuthProvider>
    <div className="min-h-[100dvh] bg-gray-50 dark:bg-gray-950">
      <header className="sticky top-0 z-30 bg-amazon-blue text-white px-2 pt-[env(safe-area-inset-top)]">
        <div className="flex items-center gap-1 min-h-12">
          <Link href="/m" className="h-11 w-11 inline-flex items-center justify-center rounded-md active:bg-white/10" aria-label="Back to mobile home">
            <ChevronLeft size={22} />
          </Link>
          <div className="min-w-0 flex-1 flex items-center gap-1.5">
            <Sparkles size={16} className="shrink-0" />
            <span className="text-sm font-semibold truncate">MAXIMUS</span>
            {isAdmin && alertCount > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold">
                {alertCount > 99 ? '99+' : alertCount}
              </span>
            )}
          </div>
          <Link
            href="/m/cs-beta/holdover"
            className="h-11 px-2.5 inline-flex items-center gap-1.5 rounded-md text-sm font-medium active:bg-white/10"
          >
            <Settings size={16} />
            Holdover
          </Link>
          {isAdmin && (
            <Link
              href="/m/cs-beta/alerts"
              className="relative h-11 px-2.5 inline-flex items-center gap-1.5 rounded-md text-sm font-medium active:bg-white/10"
            >
              <Bell size={16} />
              Alerts
              {alertCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-bold leading-none">
                  {alertCount > 99 ? '99+' : alertCount}
                </span>
              )}
            </Link>
          )}
        </div>
      </header>
      <CsBetaManager phoneShell alertsHref={isAdmin ? '/m/cs-beta/alerts' : null} />
    </div>
    </AuthProvider>
  )
}
