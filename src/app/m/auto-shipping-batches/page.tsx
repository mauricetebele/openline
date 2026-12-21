import type { Metadata } from 'next'
import MobileAutoShippingBatches from './MobileAutoShippingBatches'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'Auto Shipping Batches · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first monitor for Auto Process: only the label batches and cycles it
// started (no manual batches). Login is enforced by middleware like the rest of
// /m; data comes from /api/auto-process/feed with the same access as the
// desktop Shipping Batches tab.
export default function MobileAutoShippingBatchesPage() {
  return <MobileAutoShippingBatches />
}
