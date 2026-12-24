export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import CsBetaHoldoverPanel from '@/components/CsBetaHoldoverPanel'
import { MobileRefreshShell } from '@/components/mobile/MobileRefresh'
import { canAccessCsBeta, rolesFromCookieValues } from '@/lib/cs-beta/access'

export default function CsBetaHoldoverPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBeta(roles)) redirect('/unshipped-orders')

  return (
    <AppShell>
      <MobileRefreshShell>
        <CsBetaHoldoverPanel inboxHref="/cs-beta" />
      </MobileRefreshShell>
    </AppShell>
  )
}
