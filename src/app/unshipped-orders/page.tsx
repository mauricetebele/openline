export const dynamic = 'force-dynamic'
import AppShell from '@/components/AppShell'
import UnshippedOrders from '@/components/UnshippedOrders'

export default function UnshippedOrdersPage() {
  return (
    <AppShell>
      <div className="flex flex-col h-full overflow-hidden bg-[#F4F7FB]">
        <UnshippedOrders />
      </div>
    </AppShell>
  )
}
