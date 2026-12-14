import AppShell from '@/components/AppShell'
import AsinAnalyzer from '@/components/AsinAnalyzer'

export const dynamic = 'force-dynamic'

export default function AsinAnalyzerPage() {
  return (
    <AppShell>
      <div className="h-screen flex flex-col">
        <div className="flex-1 overflow-hidden">
          <AsinAnalyzer />
        </div>
      </div>
    </AppShell>
  )
}
