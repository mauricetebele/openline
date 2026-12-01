export const dynamic = 'force-dynamic'
import AppShell from '@/components/AppShell'
import UnshippedOrders from '@/components/UnshippedOrders'

export default function UnshippedOrdersPage() {
  return (
    <AppShell>
      <div className="flex flex-col md:h-full md:overflow-hidden relative">
        <div className="px-4 md:px-6 py-2.5 md:py-4 border-b bg-white shrink-0">
          <h1 className="text-lg md:text-xl font-bold text-gray-900">Order Fulfillment</h1>
          <p className="hidden sm:block text-sm text-gray-500 mt-0.5">Manage orders through the fulfillment pipeline — process, serialize, verify, and ship.</p>
        </div>
        <UnshippedOrders />
      </div>
    </AppShell>
  )
}
