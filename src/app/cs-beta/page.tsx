export const dynamic = 'force-dynamic'

import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import CsBetaManager from '@/components/CsBetaManager'

export default function CsBetaPage() {
  const role = cookies().get('__role')?.value
  if (role !== 'ADMIN') redirect('/unshipped-orders')

  return (
    <AppShell>
      <CsBetaManager />
    </AppShell>
  )
}
