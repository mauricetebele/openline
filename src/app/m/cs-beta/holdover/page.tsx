import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft } from 'lucide-react'
import { canAccessCsBeta, rolesFromCookieValues } from '@/lib/cs-beta/access'
import CsBetaHoldoverPanel from '@/components/CsBetaHoldoverPanel'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'CS Beta Holdover · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

export default function MobileCsBetaHoldoverPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBeta(roles)) redirect('/m')
  return (
    <div className="min-h-[100dvh] bg-gray-50 dark:bg-gray-950">
      <header className="sticky top-0 z-30 bg-amazon-blue text-white px-2 pt-[env(safe-area-inset-top)]">
        <div className="flex items-center gap-1 min-h-12">
          <Link href="/m/cs-beta" className="h-11 w-11 inline-flex items-center justify-center rounded-md active:bg-white/10" aria-label="Back to CS Beta">
            <ChevronLeft size={22} />
          </Link>
          <span className="text-sm font-semibold">Holdover</span>
        </div>
      </header>
      <CsBetaHoldoverPanel inboxHref="/m/cs-beta" />
    </div>
  )
}
