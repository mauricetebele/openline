import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import RenewedAsinRequestForm from '@/components/RenewedAsinRequestForm'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'

export const metadata = { title: 'Renewed ASIN Request' }
export const dynamic = 'force-dynamic'

export default function RenewedAsinRequestDetailPage({ params }: { params: { id: string } }) {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!roles.includes('ADMIN')) redirect('/unshipped-orders')

  return (
    <AppShell>
      <div className="p-4 md:p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">Renewed ASIN Request</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Edit the Reference ASIN, differences, title, UPC, and the Amazon case message. Approve the message to send it via Nori.
          </p>
        </div>
        <RenewedAsinRequestForm requestId={params.id} />
      </div>
    </AppShell>
  )
}
