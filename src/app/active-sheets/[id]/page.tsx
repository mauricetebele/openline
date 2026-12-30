import AppShell from '@/components/AppShell'
import ActiveSheetEditor from '@/components/ActiveSheetEditor'

export const dynamic = 'force-dynamic'

export default function ActiveSheetEditorPage({ params }: { params: { id: string } }) {
  return (
    <AppShell>
      <ActiveSheetEditor sheetId={params.id} />
    </AppShell>
  )
}
