import type { Metadata } from 'next'
import MobileShippingManifest from './MobileShippingManifest'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'Live Shipping Manifest · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first Live Shipping Manifest. Same data, filters and live UPS/FedEx
// tracking as /shipping-manifest (shared useShippingManifest hook). Login is
// enforced by middleware like the rest of /m; EMPLOYEE is blocked the same way
// as the desktop page (Reports section).
export default function MobileShippingManifestPage() {
  return <MobileShippingManifest />
}
