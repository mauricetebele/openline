import type { Metadata } from 'next'
import MobileMarketplaceSkus from './MobileMarketplaceSkus'

export const dynamic = 'force-dynamic'

// Same install manifest as /m (otherwise the shared /m layout's Removal Photos
// manifest would apply), so "Add to Home Screen" here installs the Openline shortcut.
export const metadata: Metadata = {
  title: 'Marketplace SKUs · Openline Mobile',
  manifest: '/manifest-mobile.webmanifest',
  appleWebApp: { capable: true, title: 'Openline', statusBarStyle: 'black-translucent' },
}

// Phone-first Marketplace SKUs. Same data/actions as /marketplace-skus (shared
// useMarketplaceSkuManager hook); login is enforced by middleware like all of /m.
export default function MobileMarketplaceSkusPage() {
  return <MobileMarketplaceSkus />
}
