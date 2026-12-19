import type { Metadata } from 'next'
import MobileSalesStats from './MobileSalesStats'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'Sales Stats · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first Sales Statistics. Same data, filters, and export as /sales-stats
// (shared useSalesStatsReport + GET /api/sales-stats). Login is enforced by
// middleware like the rest of /m; employees are blocked the same way as desktop.
export default function MobileSalesStatsPage() {
  return <MobileSalesStats />
}
