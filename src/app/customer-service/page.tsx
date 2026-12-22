export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import AppShell from '@/components/AppShell'
import CustomerServiceShell from '@/components/CustomerServiceShell'
import CustomerServiceCases from '@/components/CustomerServiceCases'

export default function CustomerServicePage() {
  // Choose the shell by ALL roles (primary + secondary), not just the primary —
  // a multi-role user (e.g. Resolution Provider who is also a CS agent) must get
  // the CustomerServiceShell, otherwise AppShell bounces them back to their
  // primary role's home.
  const roles = (cookies().get('__roles')?.value || cookies().get('__role')?.value || '').split(',')

  if (roles.includes('MARKETPLACE_CS')) {
    return (
      <CustomerServiceShell>
        <CustomerServiceCases />
      </CustomerServiceShell>
    )
  }

  return (
    <AppShell>
      <CustomerServiceCases />
    </AppShell>
  )
}
