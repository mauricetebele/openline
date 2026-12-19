import type { Metadata } from 'next'
import { Suspense } from 'react'
import MobileInventory from './MobileInventory'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'View Stock · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first View Stock. Same data/actions as /inventory (shared useInventoryView
// + per-tool hooks); login is enforced by middleware like all of /m.
// Suspense: the view reads ?search= / ?open= via useSearchParams.
export default function MobileInventoryPage() {
  return (
    <Suspense fallback={<div className="min-h-[100dvh] bg-gray-50" />}>
      <MobileInventory />
    </Suspense>
  )
}
