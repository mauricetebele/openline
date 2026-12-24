export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import CsBetaAlertsManager from '@/components/CsBetaAlertsManager'
import { MobileRefreshShell } from '@/components/mobile/MobileRefresh'
import { canAccessCsBetaAlerts, rolesFromCookieValues } from '@/lib/cs-beta/access'

export default function CsBetaAlertsPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBetaAlerts(roles)) redirect('/cs-beta')

  return (
    <AppShell>
      <MobileRefreshShell>
        <CsBetaAlertsManager inboxHref="/cs-beta" />
      </MobileRefreshShell>
    </AppShell>
  )
}
