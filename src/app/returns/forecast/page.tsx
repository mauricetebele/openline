import AppShell from '@/components/AppShell'
import MFNReturnsForecast from '@/components/MFNReturnsForecast'

export const dynamic = 'force-dynamic'

export default function ReturnsForecastPage() {
  return (
    <AppShell>
      <div className="h-screen flex flex-col">
        <div className="flex-1 overflow-hidden">
          <MFNReturnsForecast />
        </div>
      </div>
    </AppShell>
  )
}
