import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { canAccessCsBetaAlerts, rolesFromCookieValues } from '@/lib/cs-beta/access'
import MobileCsBetaAlerts from './MobileCsBetaAlerts'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'MAXIMUS Alerts · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

export default function MobileCsBetaAlertsPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBetaAlerts(roles)) redirect('/m/cs-beta')
  return <MobileCsBetaAlerts />
}
