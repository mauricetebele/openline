'use client'

/**
 * Shared Live Shipping Manifest state: Eastern-day date range, quick picks,
 * channel / carrier / marketplace / not-scanned / search filters, pagination,
 * and the live UPS + FedEx batch tracking pull. Desktop /shipping-manifest and
 * mobile /m/shipping-manifest both use this, so filters and tracking behave
 * identically against GET /api/shipping-manifest + POST /api/ups/batch-track.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { detectCarrier } from '@/lib/tracking-utils'

export interface ManifestRow {
  id: string
  source: 'marketplace' | 'wholesale' | 'vendorRMA' | 'fba' | 'repair' | 'accessorial'
  olmNumber: number | null
  amazonOrderId: string | null
  orderRef: string | null
  customerName: string | null
  carrier: string | null
  carrierNorm: string | null
  serviceCode: string | null
  orderSource: string | null
  shipDate: string | null
  trackingNumber: string | null
}

export interface TrackingInfo {
  status: string
  deliveredAt: string | null
  estimatedDelivery: string | null
}

export type TrackingResult = TrackingInfo | { error: string }

export type ChannelFilter = 'all' | 'marketplace' | 'wholesale' | 'vendorRMA' | 'fba' | 'repair' | 'accessorial'

export const PAGE_SIZES = [25, 50, 100] as const

export const CHANNEL_OPTIONS: { value: ChannelFilter; label: string }[] = [
  { value: 'all', label: 'All Channels' },
  { value: 'marketplace', label: 'Marketplace' },
  { value: 'accessorial', label: 'Accessorial' },
  { value: 'wholesale', label: 'Wholesale' },
  { value: 'vendorRMA', label: 'Vendor RMA' },
  { value: 'fba', label: 'FBA' },
  { value: 'repair', label: 'Repair' },
]

export const CARRIER_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'All Carriers' },
  { value: 'UPS', label: 'UPS' },
  { value: 'FedEx', label: 'FedEx' },
  { value: 'USPS', label: 'USPS' },
]

export const MARKETPLACE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'All Marketplaces' },
  { value: 'amazon', label: 'Amazon' },
  { value: 'backmarket', label: 'BackMarket' },
  { value: 'wholesale', label: 'Wholesale' },
]

export const QUICK_FILTERS = [
  { label: 'Today', days: 0 },
  { label: 'Yesterday', days: 1 },
  { label: 'Last 3 Days', days: 3 },
  { label: 'Last 7 Days', days: 7 },
] as const

export function formatDate(iso: string | null) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

// "No scans out" — the carrier has a label on file but hasn't physically
// scanned/taken possession of the package yet (still pre-transit).
export const NOT_SCANNED_RE = /label created|shipment ready|pre-?shipment|order processed|ready for ups|shipment information|information sent|billing information|awaiting|pending|not yet|no status|manifest/i

/**
 * True when a package has received no carrier scans yet: a pre-transit status
 * (Label Created, Shipment info sent to FedEx, …) OR a tracking error / no data.
 * Rows still loading (undefined info) are NOT counted to avoid flicker.
 */
export function isNotScanned(info: TrackingResult | undefined): boolean {
  if (!info) return false
  if ('error' in info) return true
  return NOT_SCANNED_RE.test(info.status)
}

export type TrackingTone = 'noScan' | 'delivered' | 'outForDelivery' | 'notScanned' | 'inTransit' | 'cancelled' | 'other'

/** Visual bucket for a tracking result (order of checks matters — mirrors the desktop badge). */
export function trackingTone(info: TrackingResult): TrackingTone {
  if ('error' in info) return 'noScan'
  const s = info.status.toLowerCase()
  if (s.includes('delivered')) return 'delivered'
  if (s.includes('out for delivery')) return 'outForDelivery'
  if (NOT_SCANNED_RE.test(s)) return 'notScanned'
  if (s.includes('in transit') || s.includes('on the way') || s.includes('picked up')) return 'inTransit'
  if (s.includes('cancel')) return 'cancelled'
  return 'other'
}

export function isTrackableNumber(tn: string | null): tn is string {
  if (!tn) return false
  const c = detectCarrier(tn)
  return c === 'UPS' || c === 'FEDEX'
}

// The manifest filters by Eastern (warehouse) calendar day, NOT UTC — otherwise
// an afternoon EST shipment lands on the next UTC day and "Today" misses it.
export function easternToday(): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}
export function ymdMinusDays(ymd: string, days: number): string {
  // Noon UTC keeps whole-day stepping safe across DST; we only use the date part.
  const d = new Date(ymd + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

export function useShippingManifest() {
  const today = easternToday()

  const [startDate, setStartDate] = useState(today)
  const [endDate, setEndDate] = useState(today)
  const [rows, setRows] = useState<ManifestRow[]>([])
  const [loading, setLoading] = useState(false)
  const [trackingMap, setTrackingMap] = useState<Record<string, TrackingResult>>({})
  const [trackingLoading, setTrackingLoading] = useState<Set<string>>(new Set())
  // Mirror of trackingMap read inside the tracking effect without making it a
  // dependency (which would retrigger the pull every time a result comes back).
  const trackingMapRef = useRef(trackingMap)
  trackingMapRef.current = trackingMap

  // Filters
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('all')
  const [carrierFilter, setCarrierFilter] = useState('')
  const [marketplaceFilter, setMarketplaceFilter] = useState('')
  const [notScannedOnly, setNotScannedOnly] = useState(false)
  const [search, setSearch] = useState('')

  const q = search.trim().toLowerCase()
  const filtered = rows.filter((r) => {
    if (channelFilter !== 'all' && r.source !== channelFilter) return false
    if (carrierFilter && (r.carrierNorm || '') !== carrierFilter) return false
    if (marketplaceFilter) {
      if (r.source === 'wholesale') return marketplaceFilter === 'wholesale'
      if ((r.orderSource || 'amazon') !== marketplaceFilter) return false
    }
    if (notScannedOnly && !isNotScanned(r.trackingNumber ? trackingMap[r.trackingNumber] : undefined)) return false
    if (q) {
      const hay = [r.orderRef, r.customerName, r.trackingNumber, r.carrier, r.amazonOrderId, r.olmNumber]
        .filter(Boolean).join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  // Trackable (UPS/FedEx) numbers for the CURRENTLY-FILTERED shipments — the only
  // ones we pull live tracking for. Excludes the notScannedOnly filter (it depends
  // on tracking results) and pagination, so narrowing channel/carrier/marketplace/
  // search shrinks the pull. Memoized so results arriving don't retrigger it.
  const trackTargets = useMemo(() => {
    const nums = rows.filter((r) => {
      if (channelFilter !== 'all' && r.source !== channelFilter) return false
      if (carrierFilter && (r.carrierNorm || '') !== carrierFilter) return false
      if (marketplaceFilter) {
        if (r.source === 'wholesale') return marketplaceFilter === 'wholesale'
        if ((r.orderSource || 'amazon') !== marketplaceFilter) return false
      }
      if (q) {
        const hay = [r.orderRef, r.customerName, r.trackingNumber, r.carrier, r.amazonOrderId, r.olmNumber]
          .filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
      .map((r) => r.trackingNumber)
      .filter(isTrackableNumber)
    return Array.from(new Set(nums))
  }, [rows, channelFilter, carrierFilter, marketplaceFilter, q])

  // Pagination
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState<number>(25)

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const paged = filtered.slice(page * pageSize, (page + 1) * pageSize)

  const fetchOrders = useCallback(async () => {
    setLoading(true)
    setTrackingMap({})
    setPage(0)
    try {
      const res = await fetch(`/api/shipping-manifest?startDate=${startDate}&endDate=${endDate}`)
      if (!res.ok) throw new Error('Failed to fetch')
      const data: ManifestRow[] = await res.json()
      setRows(data)
    } catch {
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [startDate, endDate])

  // Fetch on mount (today's orders)
  useEffect(() => { fetchOrders() }, [fetchOrders])

  // Batch-fetch UPS + FedEx tracking for ONLY the currently-filtered shipments,
  // and only for numbers not already fetched — so narrowing the filter (or a
  // narrow date range) keeps the pull small instead of hitting every shipment.
  useEffect(() => {
    if (trackTargets.length === 0) return
    const cached = trackingMapRef.current
    const toFetch = trackTargets.filter((tn) => !(tn in cached))
    if (toFetch.length === 0) return

    const batches: string[][] = []
    for (let i = 0; i < toFetch.length; i += 20) {
      batches.push(toFetch.slice(i, i + 20))
    }

    setTrackingLoading((prev) => {
      const next = new Set(prev)
      toFetch.forEach((tn) => next.add(tn))
      return next
    })

    let cancelled = false
    ;(async () => {
      for (const batch of batches) {
        if (cancelled) return
        try {
          const res = await fetch('/api/ups/batch-track', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trackingNumbers: batch }),
          })
          if (res.ok) {
            const data: { results: Record<string, TrackingResult> } = await res.json()
            if (!cancelled) setTrackingMap((prev) => ({ ...prev, ...data.results }))
          }
        } catch { /* ignore */ }
        setTrackingLoading((prev) => {
          const next = new Set(prev)
          batch.forEach((tn) => next.delete(tn))
          return next
        })
      }
    })()

    return () => { cancelled = true }
  }, [trackTargets])

  function setQuickRange(daysBack: number) {
    setStartDate(ymdMinusDays(today, daysBack))
    setEndDate(today)
  }

  function isQuickActive(days: number) {
    return startDate === ymdMinusDays(today, days) && endDate === today
  }

  function resetDates() {
    setStartDate(today)
    setEndDate(today)
  }

  return {
    today,
    startDate, setStartDate, endDate, setEndDate,
    rows, loading, fetchOrders,
    trackingMap, trackingLoading,
    channelFilter, setChannelFilter,
    carrierFilter, setCarrierFilter,
    marketplaceFilter, setMarketplaceFilter,
    notScannedOnly, setNotScannedOnly,
    search, setSearch,
    filtered,
    page, setPage, pageSize, setPageSize, totalPages, paged,
    setQuickRange, isQuickActive, resetDates,
  }
}
