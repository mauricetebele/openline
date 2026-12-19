import type { Metadata } from 'next'
import MobileFulfillment from './MobileFulfillment'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'Fulfillment · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first Order Fulfillment. Same data and actions as /unshipped-orders;
// login is enforced by middleware like the rest of /m.
export default function MobileFulfillmentPage() {
  return <MobileFulfillment />
}
