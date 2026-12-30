import AppShell from '@/components/AppShell'
import ActiveSheetsList from '@/components/ActiveSheetsList'

export const dynamic = 'force-dynamic'

export default function ActiveSheetsPage() {
  return (
    <AppShell>
      <ActiveSheetsList />
    </AppShell>
  )
}
