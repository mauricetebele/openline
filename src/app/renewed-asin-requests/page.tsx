import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import RenewedAsinRequestList from '@/components/RenewedAsinRequestList'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'

export const metadata = { title: 'Renewed ASIN Requests' }
export const dynamic = 'force-dynamic'

export default function RenewedAsinRequestsPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!roles.includes('ADMIN')) redirect('/unshipped-orders')

  return (
    <AppShell>
      <div className="p-4 md:p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">Renewed ASIN Requests</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Ask Amazon Renewed to create a new ASIN from a Reference ASIN, a list of differences, and a blank UPC.
          </p>
        </div>
        <RenewedAsinRequestList />
      </div>
    </AppShell>
  )
}
