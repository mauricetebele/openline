'use client'

import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import CsBetaAlertsManager from '@/components/CsBetaAlertsManager'

export default function MobileCsBetaAlerts() {
  return (
    <div className="min-h-[100dvh] bg-gray-50 dark:bg-gray-950">
      <header className="sticky top-0 z-30 bg-amazon-blue text-white px-2 pt-[env(safe-area-inset-top)]">
        <div className="flex items-center gap-1 min-h-12">
          <Link href="/m/cs-beta" className="h-11 w-11 inline-flex items-center justify-center rounded-md active:bg-white/10" aria-label="Back to CS Beta">
            <ChevronLeft size={22} />
          </Link>
          <span className="text-sm font-semibold">CS Beta Alerts</span>
        </div>
      </header>
      <CsBetaAlertsManager inboxHref="/m/cs-beta" />
    </div>
  )
}
