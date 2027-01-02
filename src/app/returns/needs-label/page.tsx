import AppShell from '@/components/AppShell'
import MFNNeedsLabelManager from '@/components/MFNNeedsLabelManager'

export const dynamic = 'force-dynamic'

export default function NeedsLabelPage() {
  return (
    <AppShell>
      <div className="h-screen flex flex-col">
        <div className="flex-1 overflow-hidden">
          <MFNNeedsLabelManager />
        </div>
      </div>
    </AppShell>
  )
}
