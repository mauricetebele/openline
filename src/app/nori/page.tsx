import AppShell from '@/components/AppShell'
import NoriControlPanel from '@/components/NoriControlPanel'

export const metadata = { title: 'Nori' }

export default function NoriPage() {
  return (
    <AppShell>
      <div className="p-6">
        <div className="mb-4">
          <h1 className="text-xl font-semibold dark:text-gray-100">Nori</h1>
          <p className="text-sm text-gray-500 dark:text-gray-400">Send a request to Nori (Grok Bot). Results will appear in your Grok Bot chat.</p>
        </div>
        <NoriControlPanel />
      </div>
    </AppShell>
  )
}
