export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import CsBetaManager from '@/components/CsBetaManager'
import { MobileRefreshShell } from '@/components/mobile/MobileRefresh'
import { canAccessCsBeta, rolesFromCookieValues } from '@/lib/cs-beta/access'

export default function CsBetaPage() {
  // Admins and Marketplace CS agents (primary or secondary role) may use the CS
  // Beta feature. Read the multi-role cookie, falling back to the single role.
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBeta(roles)) redirect('/unshipped-orders')

  return (
    <AppShell>
      <MobileRefreshShell>
        <CsBetaManager />
      </MobileRefreshShell>
    </AppShell>
  )
}
