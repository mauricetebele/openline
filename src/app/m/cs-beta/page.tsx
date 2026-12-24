export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft, Sparkles } from 'lucide-react'
import CsBetaManager from '@/components/CsBetaManager'
import { canAccessCsBeta, rolesFromCookieValues } from '@/lib/cs-beta/access'

export default function MobileCsBetaPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBeta(roles)) redirect('/m')

  return (
    <div className="min-h-[100dvh] bg-gray-50 text-gray-900">
      <header className="sticky top-0 z-30 bg-amazon-blue text-white px-2 pt-[calc(env(safe-area-inset-top)+8px)] pb-2">
        <div className="flex items-center gap-1 min-w-0">
          <Link
            href="/m"
            className="h-11 w-11 shrink-0 inline-flex items-center justify-center rounded-md active:bg-white/10"
            aria-label="Back to mobile home"
          >
            <ChevronLeft size={22} />
          </Link>
          <h1 className="text-base font-semibold flex items-center gap-1.5 min-w-0">
            <Sparkles size={16} className="shrink-0" />
            CS Beta
          </h1>
        </div>
      </header>
      <CsBetaManager phoneShell />
    </div>
  )
}
