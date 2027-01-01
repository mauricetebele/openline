import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import AppShell from '@/components/AppShell'
import BlankUpcBank from '@/components/BlankUpcBank'
import { rolesFromCookieValues } from '@/lib/cs-beta/access'

export const metadata = { title: 'Blank UPC Bank' }
export const dynamic = 'force-dynamic'

export default function BlankUpcBankPage() {
  const cookieStore = cookies()
  const roles = rolesFromCookieValues(cookieStore.get('__roles')?.value, cookieStore.get('__role')?.value)
  if (!roles.includes('ADMIN')) redirect('/unshipped-orders')

  return (
    <AppShell>
      <div className="p-4 md:p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">Blank UPC Bank</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Import unused UPC-A codes. Each Renewed ASIN request is assigned one code atomically.
          </p>
        </div>
        <BlankUpcBank />
      </div>
    </AppShell>
  )
}
