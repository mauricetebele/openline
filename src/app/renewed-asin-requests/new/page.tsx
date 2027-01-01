import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import RenewedAsinRequestForm from '@/components/RenewedAsinRequestForm'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'

export const metadata = { title: 'New Renewed ASIN Request' }
export const dynamic = 'force-dynamic'

export default function NewRenewedAsinRequestPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!roles.includes('ADMIN')) redirect('/unshipped-orders')

  return (
    <AppShell>
      <div className="p-4 md:p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">New Renewed ASIN Request</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Find a similar Renewed listing, record the differences, and let Nori propose the new title.
          </p>
        </div>
        <RenewedAsinRequestForm />
      </div>
    </AppShell>
  )
}
