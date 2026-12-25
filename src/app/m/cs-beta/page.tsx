import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { canAccessCsBeta, rolesFromCookieValues } from '@/lib/cs-beta/access'
import MobileCsBeta from './MobileCsBeta'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'MAXIMUS · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

export default function MobileCsBetaPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!canAccessCsBeta(roles)) redirect('/m')
  const isAdmin = roles.includes('ADMIN')
  return <MobileCsBeta isAdmin={isAdmin} />
}
