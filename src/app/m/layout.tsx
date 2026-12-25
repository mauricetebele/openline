import type { Metadata } from 'next'
import { MobileRefreshShell } from '@/components/mobile/MobileRefresh'
import ActivityTracker from '@/components/ActivityTracker'

export const metadata: Metadata = {
  title: 'Removal Photos',
  // Scoped manifest so "Add to Home Screen" launches straight to /m/removals
  // (overrides the app-wide manifest whose start_url is "/").
  manifest: '/manifest-removals.webmanifest',
  appleWebApp: { capable: true, title: 'Removal Photos', statusBarStyle: 'black-translucent' },
}

// Phone-first shell for every /m route. Intentionally does NOT use the desktop
// AppShell/nav — it's a focused, full-screen mobile surface. Pull-to-refresh
// lives here so every /m page gets the same gesture.
export default function MobileLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-gray-50 text-gray-900">
      <ActivityTracker surface="mobile" />
      <MobileRefreshShell>{children}</MobileRefreshShell>
    </div>
  )
}
