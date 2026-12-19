/**
 * Very light, decorative marketplace-branding watermark rendered behind the
 * content of each order card on the mobile fulfillment page.
 *
 * The card must be `relative` and clip its corners (`overflow-hidden`); the
 * card content must sit in a later, positioned layer so it paints on top.
 *
 * Logos are loaded as <img> from /public/logos, so each SVG document is
 * isolated: no duplicate-id clashes when the same logo renders on many cards.
 */

type WatermarkSpec = { src: string; className: string }

// Order sources that reach /m/fulfillment: 'amazon' (default when missing),
// 'backmarket' (from /api/orders) and 'wholesale' (from /api/wholesale/orders/for-grid).
const LOGOS: Record<string, WatermarkSpec> = {
  amazon: { src: '/logos/amazon.svg', className: 'w-[180px] opacity-[0.07]' },
  backmarket: { src: '/logos/backmarket-full.svg', className: 'w-[190px] opacity-[0.06]' },
  wholesale: { src: '/logos/olm-logo.svg', className: 'w-[130px] opacity-[0.10]' },
}

const POSITION = 'absolute right-3 top-1/2 -translate-y-1/2 -rotate-[8deg] select-none'

export default function MarketplaceWatermark({ source }: { source?: string | null }) {
  const key = (source || 'amazon').toLowerCase()
  const spec = LOGOS[key]
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
      {spec ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={spec.src} alt="" draggable={false} className={`${POSITION} h-auto max-w-none ${spec.className}`} />
      ) : (
        // Unknown channel: its name as a plain wordmark (never a broken image).
        <span className={`${POSITION} whitespace-nowrap text-[44px] font-black uppercase tracking-wider text-gray-900 opacity-[0.06]`}>
          {key}
        </span>
      )}
    </div>
  )
}
