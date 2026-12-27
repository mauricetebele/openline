import AppShell from '@/components/AppShell'
import GwsBotPanel from '@/components/GwsBotPanel'

export const metadata = { title: 'GWS Bot' }

export default function GwsBotPage() {
  return (
    <AppShell>
      <div className="p-6">
        <GwsBotPanel />
      </div>
    </AppShell>
  )
}
