'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { clsx } from 'clsx'
import { detectCarrier, trackingUrl } from '@/lib/tracking-utils'

interface ManifestRow {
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

interface TrackingInfo {
  status: string
  deliveredAt: string | null
  estimatedDelivery: string | null
}

type TrackingResult = TrackingInfo | { error: string }

const PAGE_SIZES = [25, 50, 100] as const

function formatDate(iso: string | null) {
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
const NOT_SCANNED_RE = /label created|shipment ready|pre-?shipment|order processed|ready for ups|shipment information|information sent|billing information|awaiting|pending|not yet|no status|manifest/i

/**
 * True when a package has received no carrier scans yet: a pre-transit status
 * (Label Created, Shipment info sent to FedEx, …) OR a tracking error / no data.
 * Rows still loading (undefined info) are NOT counted to avoid flicker.
 */
function isNotScanned(info: TrackingResult | undefined): boolean {
  if (!info) return false
  if ('error' in info) return true
  return NOT_SCANNED_RE.test(info.status)
}

function statusBadge(info: TrackingResult | undefined, loading: boolean) {
  if (loading) {
    return <Loader2 size={12} className="animate-spin text-gray-400" />
  }
  if (!info) return <span className="text-gray-400">—</span>

  if ('error' in info) {
    // No trackable scan data — treat as "not scanned" so it's visible.
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-800 border border-amber-300 cursor-help"
        title={info.error}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" /> No Scan
      </span>
    )
  }

  const s = info.status.toLowerCase()
  if (s.includes('delivered')) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-green-100 text-green-700 border border-green-200">
        {info.status}
      </span>
    )
  }
  if (s.includes('out for delivery')) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-100 text-blue-700 border border-blue-200">
        {info.status}
      </span>
    )
  }
  // Not-scanned (pre-transit) — split out into its own attention badge.
  if (NOT_SCANNED_RE.test(s)) {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-300"
        title="No carrier scans yet — label created but not picked up">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" /> {info.status}
      </span>
    )
  }
  if (s.includes('in transit') || s.includes('on the way') || s.includes('picked up')) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-600 border border-gray-200">
        {info.status}
      </span>
    )
  }
  if (s.includes('cancel')) {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700 border border-red-200">
        {info.status}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 text-gray-500 border border-gray-200">
      {info.status}
    </span>
  )
}

// The manifest filters by Eastern (warehouse) calendar day, NOT UTC — otherwise
// an afternoon EST shipment lands on the next UTC day and "Today" misses it.
function easternToday(): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
}
function ymdMinusDays(ymd: string, days: number): string {
  // Noon UTC keeps whole-day stepping safe across DST; we only use the date part.
  const d = new Date(ymd + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

export default function ShippingManifest() {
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
  const [channelFilter, setChannelFilter] = useState<'all' | 'marketplace' | 'wholesale' | 'vendorRMA' | 'fba' | 'repair' | 'accessorial'>('all')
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
      .filter((tn): tn is string => {
        if (!tn) return false
        const c = detectCarrier(tn)
        return c === 'UPS' || c === 'FEDEX'
      })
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

  const quickFilters = [
    { label: 'Today', days: 0 },
    { label: 'Yesterday', days: 1 },
    { label: 'Last 3 Days', days: 3 },
    { label: 'Last 7 Days', days: 7 },
  ]

  function isQuickActive(days: number) {
    return startDate === ymdMinusDays(today, days) && endDate === today
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-6 py-4 border-b bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0">
        <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100">Live Shipping Manifest</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
          Track all shipped orders with live UPS and FedEx tracking status.
        </p>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 px-6 py-3 border-b bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0">
        {/* Quick pick buttons */}
        <div className="flex gap-1">
          {quickFilters.map(({ label, days }) => {
            const active = isQuickActive(days)
            return (
              <button
                key={label}
                onClick={() => setQuickRange(days)}
                className={`px-3 py-1.5 text-xs rounded-lg border font-medium transition-colors ${
                  active
                    ? 'bg-amazon-orange text-white border-amazon-orange'
                    : 'bg-white text-gray-600 border-gray-200 hover:border-amazon-orange hover:text-amazon-orange dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600 dark:hover:border-amazon-orange'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>

        {/* Custom date range */}
        <div className="flex items-center gap-2">
          <input
            type="date"
            className="input w-36"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
          <span className="text-xs text-gray-400">to</span>
          <input
            type="date"
            className="input w-36"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
          />
        </div>

        <button
          onClick={fetchOrders}
          className="px-3 py-1.5 text-xs rounded-lg border font-medium bg-amazon-blue text-white border-amazon-blue hover:bg-amazon-blue/90 transition-colors"
        >
          Apply
        </button>
        <button
          onClick={() => { setStartDate(today); setEndDate(today) }}
          className="px-3 py-1.5 text-xs rounded-lg border font-medium bg-white text-gray-600 border-gray-200 hover:border-gray-400 transition-colors dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600"
        >
          Reset
        </button>

        {/* Channel filter */}
        <select
          value={channelFilter}
          onChange={(e) => { setChannelFilter(e.target.value as 'all' | 'marketplace' | 'wholesale' | 'vendorRMA' | 'fba' | 'repair' | 'accessorial'); setPage(0) }}
          className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white font-medium text-gray-600 focus:outline-none focus:ring-2 focus:ring-amazon-blue dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600"
        >
          <option value="all">All Channels</option>
          <option value="marketplace">Marketplace</option>
          <option value="accessorial">Accessorial</option>
          <option value="wholesale">Wholesale</option>
          <option value="vendorRMA">Vendor RMA</option>
          <option value="fba">FBA</option>
          <option value="repair">Repair</option>
        </select>

        {/* Carrier filter */}
        <select
          value={carrierFilter}
          onChange={(e) => { setCarrierFilter(e.target.value); setPage(0) }}
          className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white font-medium text-gray-600 focus:outline-none focus:ring-2 focus:ring-amazon-blue dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600"
        >
          <option value="">All Carriers</option>
          <option value="UPS">UPS</option>
          <option value="FedEx">FedEx</option>
          <option value="USPS">USPS</option>
        </select>

        {/* Marketplace filter */}
        <select
          value={marketplaceFilter}
          onChange={(e) => { setMarketplaceFilter(e.target.value); setPage(0) }}
          className="px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 bg-white font-medium text-gray-600 focus:outline-none focus:ring-2 focus:ring-amazon-blue dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600"
        >
          <option value="">All Marketplaces</option>
          <option value="amazon">Amazon</option>
          <option value="backmarket">BackMarket</option>
          <option value="wholesale">Wholesale</option>
        </select>

        {/* No scans out filter */}
        <label
          title="Show only packages with no carrier scans yet (label created / not picked up, or no tracking data)"
          className={clsx(
            'flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer select-none border transition-colors',
            notScannedOnly
              ? 'bg-amber-500 text-white border-amber-500'
              : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400 dark:bg-gray-800 dark:text-gray-300 dark:border-gray-600',
          )}
        >
          <input type="checkbox" checked={notScannedOnly} onChange={(e) => { setNotScannedOnly(e.target.checked); setPage(0) }} className="sr-only" />
          <span className={clsx('w-1.5 h-1.5 rounded-full', notScannedOnly ? 'bg-white' : 'bg-amber-500')} />
          No scans out
        </label>

        {/* Search */}
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0) }}
            placeholder="Search order, customer, tracking…"
            className="h-[30px] w-64 rounded-lg border border-gray-200 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 pl-8 pr-7 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue"
          />
          {search && (
            <button onClick={() => { setSearch(''); setPage(0) }} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"><X size={13} /></button>
          )}
        </div>

        {/* Row count */}
        <span className="ml-auto text-xs text-gray-400">
          {filtered.length} order{filtered.length !== 1 ? 's' : ''}{channelFilter !== 'all' ? ` (${rows.length} total)` : ''}
        </span>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-gray-400" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex items-center justify-center py-20 text-sm text-gray-400">
            No shipped orders found for this date range.
          </div>
        ) : (
          <table className="w-full text-xs dark:text-gray-200">
            <thead className="sticky top-0 bg-gray-800 border-b-2 border-gray-700 z-10">
              <tr>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Source</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Order #</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Carrier</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Service</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Ship Date</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Tracking #</th>
                <th className="px-3 py-2.5 text-left font-semibold text-gray-100 whitespace-nowrap">Tracking Status</th>
              </tr>
            </thead>
            <tbody>
              {paged.map((row, i) => {
                const carrier = row.trackingNumber ? detectCarrier(row.trackingNumber) : null
                const isTrackable = carrier === 'UPS' || carrier === 'FEDEX'
                const tLoading = row.trackingNumber ? trackingLoading.has(row.trackingNumber) : false
                const tInfo = row.trackingNumber ? trackingMap[row.trackingNumber] : undefined

                return (
                  <tr
                    key={row.id}
                    className={`border-b border-gray-200 dark:border-gray-700 last:border-0 transition-colors align-middle ${
                      i % 2 === 0
                        ? 'bg-white hover:bg-blue-50/50 dark:bg-gray-900 dark:hover:bg-gray-800/70'
                        : 'bg-gray-50 hover:bg-blue-50/50 dark:bg-gray-800/50 dark:hover:bg-gray-800/70'
                    }`}
                  >
                    <td className="px-3 py-1.5">
                      {row.source === 'wholesale' ? (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-orange-100 text-orange-700 border border-orange-200">WS</span>
                      ) : row.source === 'vendorRMA' ? (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700 border border-purple-200">VRMA</span>
                      ) : row.source === 'fba' ? (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-teal-100 text-teal-700 border border-teal-200">FBA</span>
                      ) : row.source === 'repair' ? (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-rose-100 text-rose-700 border border-rose-200">REPAIR</span>
                      ) : row.source === 'accessorial' ? (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">ACC</span>
                      ) : (
                        <span className="inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-100 text-blue-700 border border-blue-200">MKT</span>
                      )}
                    </td>
                    <td className="px-3 py-1.5 font-mono">
                      {row.source === 'wholesale' ? (
                        <span>
                          <span className="text-orange-600 font-medium">{row.orderRef}</span>
                          {row.customerName && <span className="text-gray-400 ml-1.5 font-sans">{row.customerName}</span>}
                        </span>
                      ) : row.source === 'vendorRMA' ? (
                        <span>
                          <span className="text-purple-600 font-medium">{row.orderRef}</span>
                          {row.customerName && <span className="text-gray-400 ml-1.5 font-sans">{row.customerName}</span>}
                        </span>
                      ) : row.source === 'fba' ? (
                        <span>
                          <span className="text-teal-600 font-medium">{row.orderRef}</span>
                          {row.customerName && <span className="text-gray-400 ml-1.5 font-sans">{row.customerName}</span>}
                        </span>
                      ) : row.source === 'repair' ? (
                        <span>
                          <span className="text-rose-600 font-medium">{row.orderRef}</span>
                          {row.customerName && <span className="text-gray-400 ml-1.5 font-sans">{row.customerName}</span>}
                        </span>
                      ) : row.source === 'accessorial' ? (
                        <span>
                          {row.olmNumber ? <span className="text-gray-500 mr-1.5">OLM-{row.olmNumber}</span> : null}
                          <span className="text-amber-700 font-medium">{row.amazonOrderId}</span>
                        </span>
                      ) : (
                        <span>
                          {row.olmNumber ? <span className="text-gray-500 mr-1.5">OLM-{row.olmNumber}</span> : null}
                          {row.amazonOrderId}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-1.5">{row.carrier || '—'}</td>
                    <td className="px-3 py-1.5">{row.serviceCode || '—'}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{formatDate(row.shipDate)}</td>
                    <td className="px-3 py-1.5">
                      {row.trackingNumber ? (
                        <a
                          href={trackingUrl(row.trackingNumber)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 hover:underline dark:text-blue-400"
                        >
                          {row.trackingNumber}
                        </a>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-1.5">
                      {isTrackable ? statusBadge(tInfo, tLoading) : <span className="text-gray-400">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {rows.length > 0 && (
        <div className="flex items-center justify-between px-6 py-2 border-t bg-white dark:bg-gray-900 dark:border-gray-700 shrink-0 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-gray-500">Rows per page:</span>
            <select
              className="input w-16 text-xs"
              value={pageSize}
              onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0) }}
            >
              {PAGE_SIZES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-gray-500">
              Page {page + 1} of {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={page === 0}
              className="px-2 py-1 rounded border border-gray-200 dark:border-gray-600 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              Prev
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              disabled={page >= totalPages - 1}
              className="px-2 py-1 rounded border border-gray-200 dark:border-gray-600 disabled:opacity-40 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
