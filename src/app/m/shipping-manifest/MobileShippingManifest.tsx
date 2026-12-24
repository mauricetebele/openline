'use client'
/**
 * Phone UI for the Live Shipping Manifest. ALL state — Eastern-day date range,
 * quick picks, filters, search, pagination and the live UPS/FedEx tracking pull —
 * comes from `useShippingManifest()`, the same hook that drives the desktop
 * /shipping-manifest table, so results can't drift. Presentation is phone-first:
 * shipment cards instead of the wide table and a filter sheet for the dropdowns.
 */
import { useState } from 'react'
import { clsx } from 'clsx'
import { ExternalLink, Loader2, PackageX, RefreshCw, SlidersHorizontal, Truck } from 'lucide-react'
import { detectCarrier, trackingUrl } from '@/lib/tracking-utils'
import {
  CARRIER_OPTIONS, CHANNEL_OPTIONS, MARKETPLACE_OPTIONS, PAGE_SIZES, QUICK_FILTERS,
  formatDate, isNotScanned, trackingTone, useShippingManifest,
  type ChannelFilter, type ManifestRow, type TrackingResult,
} from '@/components/useShippingManifest'
import {
  Btn, Chip, Field, HeaderButton, HeaderSearch, MobileHeader, MSheet, Pager, Switch, inputCls, selectCls,
} from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'

const SOURCE_BADGE: Record<ManifestRow['source'], { label: string; cls: string; ref: string }> = {
  marketplace: { label: 'MKT', cls: 'bg-blue-100 text-blue-700 border-blue-200', ref: 'text-gray-900' },
  accessorial: { label: 'ACC', cls: 'bg-amber-100 text-amber-800 border-amber-300', ref: 'text-amber-700' },
  wholesale: { label: 'WS', cls: 'bg-orange-100 text-orange-700 border-orange-200', ref: 'text-orange-600' },
  vendorRMA: { label: 'VRMA', cls: 'bg-purple-100 text-purple-700 border-purple-200', ref: 'text-purple-600' },
  fba: { label: 'FBA', cls: 'bg-teal-100 text-teal-700 border-teal-200', ref: 'text-teal-600' },
  repair: { label: 'REPAIR', cls: 'bg-rose-100 text-rose-700 border-rose-200', ref: 'text-rose-600' },
}

// iOS Safari treats date inputs as menu-list buttons: unless width is a fixed
// pixel length it sets a locale min-width and forces box-sizing:content-box, so
// w-full + padding overflows the 2-col grid and the From/To fields overlap.
// appearance-none skips that theme adjustment; min-w-0 lets the grid shrink.
const dateInputCls = `${inputCls} min-w-0 max-w-full appearance-none box-border [&::-webkit-date-and-time-value]:min-h-[1.2em] [&::-webkit-date-and-time-value]:text-center`

const TONE_CLS: Record<ReturnType<typeof trackingTone>, string> = {
  noScan: 'bg-amber-100 text-amber-800 border-amber-300',
  notScanned: 'bg-amber-100 text-amber-800 border-amber-300',
  delivered: 'bg-green-100 text-green-700 border-green-200',
  outForDelivery: 'bg-blue-100 text-blue-700 border-blue-200',
  inTransit: 'bg-gray-100 text-gray-600 border-gray-200',
  cancelled: 'bg-red-100 text-red-700 border-red-200',
  other: 'bg-gray-100 text-gray-500 border-gray-200',
}

function StatusPill({ info, loading, trackable }: { info: TrackingResult | undefined; loading: boolean; trackable: boolean }) {
  if (!trackable) return <span className="text-[12px] text-gray-400">No live tracking</span>
  if (loading) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] text-gray-400">
        <Loader2 size={13} className="animate-spin" /> Checking…
      </span>
    )
  }
  if (!info) return <span className="text-[12px] text-gray-400">—</span>
  const tone = trackingTone(info)
  const attention = tone === 'noScan' || tone === 'notScanned'
  return (
    <span className={clsx('inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-lg border text-[12px] leading-tight', TONE_CLS[tone], attention ? 'font-semibold' : 'font-medium')}>
      {attention && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />}
      <span className="truncate">{'error' in info ? 'No Scan' : info.status}</span>
    </span>
  )
}

function ShipmentCard({ row, info, loading }: { row: ManifestRow; info: TrackingResult | undefined; loading: boolean }) {
  const b = SOURCE_BADGE[row.source] ?? SOURCE_BADGE.marketplace
  const carrierCode = row.trackingNumber ? detectCarrier(row.trackingNumber) : null
  const trackable = carrierCode === 'UPS' || carrierCode === 'FEDEX'
  const isMkt = row.source === 'marketplace' || row.source === 'accessorial'
  const ref = isMkt ? row.amazonOrderId : row.orderRef
  const estimated = info && !('error' in info) ? info.estimatedDelivery : null
  const deliveredAt = info && !('error' in info) ? info.deliveredAt : null
  const errorText = info && 'error' in info ? info.error : null

  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm px-3.5 pt-3 pb-2.5">
      <div className="flex items-start gap-2">
        <span className={clsx('shrink-0 inline-flex px-1.5 py-0.5 rounded border text-[11px]', b.cls, row.source === 'accessorial' ? 'font-bold' : 'font-semibold')}>{b.label}</span>
        <div className="min-w-0 flex-1">
          <p className={clsx('font-mono text-[13px] font-semibold break-all leading-snug', b.ref)}>
            {isMkt && row.olmNumber ? <span className="text-gray-500 font-medium mr-1.5">OLM-{row.olmNumber}</span> : null}
            {ref || '—'}
          </p>
          {!isMkt && row.customerName && <p className="text-[12px] text-gray-500 truncate mt-0.5">{row.customerName}</p>}
        </div>
      </div>

      <p className="mt-1.5 text-[12px] text-gray-600 leading-snug">
        <span className="font-semibold text-gray-800">{row.carrier || '—'}</span>
        <span className="text-gray-300"> · </span>{row.serviceCode || '—'}
        <span className="text-gray-300"> · </span><span className="whitespace-nowrap">{formatDate(row.shipDate)}</span>
      </p>

      <div className="mt-2 pt-1.5 border-t border-gray-100 space-y-1.5">
        {row.trackingNumber ? (
          <a
            href={trackingUrl(row.trackingNumber)}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open carrier tracking for ${row.trackingNumber}`}
            className="flex items-center gap-2 min-h-[44px] -mx-1 px-1 rounded-lg active:bg-blue-50"
          >
            <Truck size={15} className="text-gray-400 shrink-0" />
            <span className="font-mono text-[13px] text-blue-600 break-all flex-1">{row.trackingNumber}</span>
            <ExternalLink size={15} className="text-blue-400 shrink-0" />
          </a>
        ) : (
          <p className="flex items-center gap-2 min-h-[32px] text-[13px] text-gray-400"><Truck size={15} className="shrink-0" /> No tracking number</p>
        )}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <StatusPill info={info} loading={loading} trackable={trackable} />
          {deliveredAt ? (
            <span className="text-[11px] text-gray-500">Delivered {formatDate(deliveredAt)}</span>
          ) : estimated ? (
            <span className="text-[11px] text-gray-500">Est. {formatDate(estimated)}</span>
          ) : null}
        </div>
        {errorText && <p className="text-[11px] text-amber-700 break-words">{errorText}</p>}
      </div>
    </div>
  )
}

export default function MobileShippingManifest() {
  const h = useShippingManifest()
  useRegisterMobileRefresh(h.fetchOrders)
  const [showFilters, setShowFilters] = useState(false)

  const activeFilters =
    (h.channelFilter !== 'all' ? 1 : 0) +
    (h.carrierFilter ? 1 : 0) +
    (h.marketplaceFilter ? 1 : 0)

  const notScannedCount = h.rows.filter((r) => isNotScanned(r.trackingNumber ? h.trackingMap[r.trackingNumber] : undefined)).length
  const checking = h.trackingLoading.size

  const rangeLabel = h.startDate === h.endDate ? h.startDate : `${h.startDate} → ${h.endDate}`
  const countText = `${h.filtered.length} order${h.filtered.length !== 1 ? 's' : ''}${h.filtered.length !== h.rows.length ? ` (${h.rows.length} total)` : ''}`
  const firstShown = h.filtered.length ? h.page * h.pageSize + 1 : 0
  const lastShown = Math.min((h.page + 1) * h.pageSize, h.filtered.length)

  function goPage(p: number) {
    h.setPage(p - 1)
    window.scrollTo({ top: 0 })
  }

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+24px)]">
      <MobileHeader
        title="Live Shipping Manifest"
        subtitle={`${rangeLabel} · Eastern time`}
        right={
          <HeaderButton label="Refresh shipments" onClick={h.fetchOrders} disabled={h.loading}>
            <RefreshCw size={20} className={h.loading ? 'animate-spin' : undefined} />
          </HeaderButton>
        }
      >
        <HeaderSearch
          value={h.search}
          onChange={(v) => { h.setSearch(v); h.setPage(0) }}
          placeholder="Search order, customer, tracking…"
        />
      </MobileHeader>

      <div className="px-3 pt-3 space-y-3">
        {/* Quick date picks (Eastern warehouse days) */}
        <div className="grid grid-cols-4 gap-1.5">
          {QUICK_FILTERS.map(({ label, days }) => (
            <Chip
              key={label}
              active={h.isQuickActive(days)}
              onClick={() => h.setQuickRange(days)}
              className={clsx('!px-1 justify-center !text-[12px]', h.isQuickActive(days) && '!bg-amazon-orange !border-amazon-orange')}
            >
              {label}
            </Chip>
          ))}
        </div>

        {/* Custom range */}
        <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
          <Field label="From">
            <input type="date" className={dateInputCls} value={h.startDate} onChange={(e) => h.setStartDate(e.target.value)} />
          </Field>
          <Field label="To">
            <input type="date" className={dateInputCls} value={h.endDate} onChange={(e) => h.setEndDate(e.target.value)} />
          </Field>
        </div>
        <div className="flex gap-2">
          <Btn tone="primary" className="flex-1" onClick={h.fetchOrders} busy={h.loading}>Apply</Btn>
          <Btn className="flex-1" onClick={h.resetDates}>Reset to today</Btn>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => setShowFilters(true)}
            className={clsx('flex-1 h-11 px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold',
              activeFilters ? 'border-amazon-blue text-amazon-blue bg-amazon-blue/5' : 'border-gray-300 text-gray-700 bg-white')}>
            <SlidersHorizontal size={16} /> Filter{activeFilters ? ` · ${activeFilters}` : ''}
          </button>
          <button
            type="button"
            role="switch"
            aria-checked={h.notScannedOnly}
            title="Show only packages with no carrier scans yet (label created / not picked up, or no tracking data)"
            onClick={() => { h.setNotScannedOnly(!h.notScannedOnly); h.setPage(0) }}
            className={clsx('flex-1 h-11 px-3 rounded-xl border inline-flex items-center justify-center gap-1.5 text-[13px] font-semibold transition-colors',
              h.notScannedOnly ? 'bg-amber-500 text-white border-amber-500' : 'bg-white text-gray-700 border-gray-300')}
          >
            <span className={clsx('w-2 h-2 rounded-full', h.notScannedOnly ? 'bg-white' : 'bg-amber-500')} />
            No scans out{notScannedCount ? ` · ${notScannedCount}` : ''}
          </button>
        </div>

        {/* Active filter summary */}
        {activeFilters > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {h.channelFilter !== 'all' && (
              <Chip active onClick={() => { h.setChannelFilter('all'); h.setPage(0) }}>
                {CHANNEL_OPTIONS.find((o) => o.value === h.channelFilter)?.label} ✕
              </Chip>
            )}
            {h.carrierFilter && (
              <Chip active onClick={() => { h.setCarrierFilter(''); h.setPage(0) }}>
                {CARRIER_OPTIONS.find((o) => o.value === h.carrierFilter)?.label} ✕
              </Chip>
            )}
            {h.marketplaceFilter && (
              <Chip active onClick={() => { h.setMarketplaceFilter(''); h.setPage(0) }}>
                {MARKETPLACE_OPTIONS.find((o) => o.value === h.marketplaceFilter)?.label} ✕
              </Chip>
            )}
          </div>
        )}

        <div className="flex items-center justify-between px-1 text-[12px] text-gray-500">
          <span className="font-semibold text-gray-700">{countText}</span>
          {checking > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 size={13} className="animate-spin" /> Live tracking… {checking}
            </span>
          )}
        </div>

        {h.loading ? (
          <div className="py-20 text-center text-sm text-gray-400">
            <Loader2 size={22} className="mx-auto animate-spin mb-2" />Loading shipments…
          </div>
        ) : h.rows.length === 0 ? (
          <div className="py-16 text-center">
            <PackageX size={36} className="mx-auto text-gray-300 mb-3" />
            <p className="text-sm font-medium text-gray-500">No shipped orders found for this date range.</p>
          </div>
        ) : h.filtered.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-400">No shipments match these filters.</p>
        ) : (
          <div className="space-y-2">
            {h.paged.map((row) => (
              <ShipmentCard
                key={row.id}
                row={row}
                info={row.trackingNumber ? h.trackingMap[row.trackingNumber] : undefined}
                loading={row.trackingNumber ? h.trackingLoading.has(row.trackingNumber) : false}
              />
            ))}
          </div>
        )}

        {/* Pagination (desktop: rows per page + Prev/Next) */}
        {!h.loading && h.rows.length > 0 && (
          <div className="pt-1">
            <Pager
              page={h.page + 1}
              totalPages={h.totalPages}
              onPage={goPage}
              rangeText={h.filtered.length ? `${firstShown}–${lastShown} of ${h.filtered.length}` : undefined}
            />
            <div className="flex items-center justify-center gap-2 pb-2">
              <span className="text-[12px] text-gray-500">Rows per page</span>
              <select
                className="h-11 rounded-xl border border-gray-300 bg-white px-3 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-amazon-blue"
                value={h.pageSize}
                onChange={(e) => { h.setPageSize(Number(e.target.value)); h.setPage(0) }}
                aria-label="Rows per page"
              >
                {PAGE_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>
        )}
      </div>

      {showFilters && (
        <MSheet
          title="Filters"
          subtitle="Same options as the desktop Live Shipping Manifest"
          onClose={() => setShowFilters(false)}
          footer={
            <div className="flex gap-2">
              <Btn
                className="flex-1"
                onClick={() => {
                  h.setChannelFilter('all'); h.setCarrierFilter(''); h.setMarketplaceFilter('')
                  h.setNotScannedOnly(false); h.setPage(0)
                }}
              >
                Clear filters
              </Btn>
              <Btn tone="primary" className="flex-1" onClick={() => setShowFilters(false)}>Show {h.filtered.length}</Btn>
            </div>
          }
        >
          <div className="p-4 space-y-4">
            <Field label="Channel">
              <select className={selectCls} value={h.channelFilter} onChange={(e) => { h.setChannelFilter(e.target.value as ChannelFilter); h.setPage(0) }}>
                {CHANNEL_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <Field label="Carrier">
              <select className={selectCls} value={h.carrierFilter} onChange={(e) => { h.setCarrierFilter(e.target.value); h.setPage(0) }}>
                {CARRIER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <Field label="Marketplace">
              <select className={selectCls} value={h.marketplaceFilter} onChange={(e) => { h.setMarketplaceFilter(e.target.value); h.setPage(0) }}>
                {MARKETPLACE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
            <div className="flex items-center justify-between min-h-[44px]">
              <div className="pr-3">
                <span className="block text-sm font-semibold text-gray-700">No scans out</span>
                <span className="block text-[11px] text-gray-400">Label created / not picked up, or no tracking data</span>
              </div>
              <Switch
                checked={h.notScannedOnly}
                onChange={() => { h.setNotScannedOnly(!h.notScannedOnly); h.setPage(0) }}
                label="No scans out"
                color="bg-amber-500"
              />
            </div>
          </div>
        </MSheet>
      )}
    </div>
  )
}
