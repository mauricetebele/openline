export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import CsBetaManager from '@/components/CsBetaManager'

export default function CsBetaPage() {
  // Admins and Marketplace CS agents (primary or secondary role) may use the CS
  // Beta feature. Read the multi-role cookie, falling back to the single role.
  const roles = (cookies().get('__roles')?.value || cookies().get('__role')?.value || '').split(',')
  const allowed = roles.includes('ADMIN') || roles.includes('MARKETPLACE_CS')
  if (!allowed) redirect('/unshipped-orders')

  return (
    <AppShell>
      <CsBetaManager />
    </AppShell>
  )
}
