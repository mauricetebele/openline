export const dynamic = 'force-dynamic'
import AppShell from '@/components/AppShell'
import SalesStatsReport from '@/components/SalesStatsReport'

export default function SalesStatsPage() {
  return (
    <AppShell>
      <div className="flex flex-col h-full overflow-hidden bg-[#F1F4F8] dark:bg-transparent">
        <div className="px-6 py-5 border-b border-gray-200/80 bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0">
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-gray-100">Sales Statistics</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Per-SKU sales breakdown across all channels with profitability metrics.
          </p>
        </div>
        <SalesStatsReport />
      </div>
    </AppShell>
  )
}
