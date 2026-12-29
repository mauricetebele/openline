import AppShell from '@/components/AppShell'
import RenewedAsinLookup from '@/components/RenewedAsinLookup'

export const metadata = { title: 'Renewed ASIN Lookup' }
export const dynamic = 'force-dynamic'

export default function RenewedAsinLookupPage() {
  return (
    <AppShell>
      <div className="p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">Renewed ASIN Lookup</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Find the Amazon Renewed catalog ASIN that matches an internal product. Search or multi-select up to 25 products, then run Find Renewed ASIN.
          </p>
        </div>
        <RenewedAsinLookup />
      </div>
    </AppShell>
  )
}
