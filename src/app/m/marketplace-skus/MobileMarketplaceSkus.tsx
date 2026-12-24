'use client'
/**
 * Phone UI for Marketplace SKUs. ALL state, API calls and handlers come from
 * `useMarketplaceSkuManager()` — the exact hook that drives the desktop
 * /marketplace-skus table — so behaviour can't drift between the two. This
 * file is presentation only: cards instead of the wide table, bottom sheets
 * instead of popovers/tooltips, and 16px / 44px controls.
 */
import { useCallback, useState } from 'react'
import { clsx } from 'clsx'
import {
  Plus, RefreshCw, Package, Upload, DollarSign, Download, Tags, Eraser, Loader2, Ban, Check, Trash2,
  Unlink, Link2, MoreHorizontal, SlidersHorizontal, ChevronDown, ExternalLink, Star, X, Pencil,
} from 'lucide-react'
import { breakdownAtPrice } from '@/lib/target-margin'
import CalculationTemplateManager from '@/components/CalculationTemplateManager'
import {
  useMarketplaceSkuManager, targetMarginState, avgLandedCost, marginAtCurrentPrice, apiPost, TABS,
  type MarketplaceSku, type MarketplaceListing, type QtyBreakdown, type ProductSearchResult,
  type MarginTarget, type MarginDetail,
} from '@/components/MarketplaceSkuManager'
import {
  MobileHeader, HeaderButton, HeaderSearch, MSheet, Btn, Switch, TapCheck, Chip, Segmented, Field,
  ErrorNote, SuccessNote, KV, Pager, ProductPicker, PhoneControls, inputCls, selectCls,
} from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'

type H = ReturnType<typeof useMarketplaceSkuManager>

const mpName = (m: string) => (m === 'backmarket' ? 'Back Market' : m === 'amazon' ? 'Amazon' : m === 'wholesale' ? 'Wholesale' : m)
const money = (v: string | number | null | undefined) => (v == null ? '—' : `$${Number(v).toFixed(2)}`)

function MarketplaceBadge({ m }: { m: string }) {
  return (
    <span className={clsx('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize',
      m === 'amazon' && 'bg-orange-100 text-orange-700',
      m === 'backmarket' && 'bg-green-100 text-green-700',
      m === 'wholesale' && 'bg-blue-100 text-blue-700',
      !['amazon', 'backmarket', 'wholesale'].includes(m) && 'bg-gray-100 text-gray-600')}>
      {mpName(m)}
    </span>
  )
}

function ChannelBadge({ channel }: { channel: string | null }) {
  if (!channel) return null
  const fba = channel === 'FBA'
  return <span className={clsx('inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold', fba ? 'bg-purple-100 text-purple-700' : 'bg-gray-200 text-gray-600')}>{fba ? 'FBA' : 'MFN'}</span>
}

// ─── Sort options (desktop has four cycling header sorts; one active at a time) ─

type SortOpt = 'none' | 'parent-asc' | 'parent-desc' | 'created-newest' | 'created-oldest' | 'sync-enabled' | 'sync-disabled' | 'rfs-desc' | 'rfs-asc'
const SORT_LABELS: Record<SortOpt, string> = {
  'none': 'Default order',
  'parent-asc': 'Product SKU A → Z',
  'parent-desc': 'Product SKU Z → A',
  'created-newest': 'Created — newest first',
  'created-oldest': 'Created — oldest first',
  'sync-enabled': 'Sync Qty — enabled first',
  'sync-disabled': 'Sync Qty — disabled first',
  'rfs-desc': 'Ready-for-sale — most first',
  'rfs-asc': 'Ready-for-sale — least first',
}
function currentSort(h: H): SortOpt {
  if (h.parentSkuSort !== 'none') return h.parentSkuSort === 'asc' ? 'parent-asc' : 'parent-desc'
  if (h.readyForSaleSort !== 'none') return h.readyForSaleSort === 'desc' ? 'rfs-desc' : 'rfs-asc'
  if (h.createdSort !== 'none') return h.createdSort === 'newest' ? 'created-newest' : 'created-oldest'
  if (h.syncQtySort !== 'none') return h.syncQtySort === 'enabled' ? 'sync-enabled' : 'sync-disabled'
  return 'none'
}
function applySort(h: H, v: SortOpt) {
  h.setParentSkuSort(v === 'parent-asc' ? 'asc' : v === 'parent-desc' ? 'desc' : 'none')
  h.setCreatedSort(v === 'created-newest' ? 'newest' : v === 'created-oldest' ? 'oldest' : 'none')
  h.setSyncQtySort(v === 'sync-enabled' ? 'enabled' : v === 'sync-disabled' ? 'disabled' : 'none')
  h.setReadyForSaleSort(v === 'rfs-desc' ? 'desc' : v === 'rfs-asc' ? 'asc' : 'none')
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function MobileMarketplaceSkus() {
  const h = useMarketplaceSkuManager()
  useRegisterMobileRefresh(h.loadAll)
  const [showActions, setShowActions] = useState(false)
  const [showFilters, setShowFilters] = useState(false)
  const [showBulk, setShowBulk] = useState(false)
  const [qtyFor, setQtyFor] = useState<QtyBreakdown | null>(null)

  const { setErr, setToast } = h
  const clearErr = useCallback(() => setErr(''), [setErr])
  const clearToast = useCallback(() => setToast(''), [setToast])

  const sort = currentSort(h)
  const activeFilters = (h.gradeFilter !== 'all' ? 1 : 0) + (h.statusFilter !== 'all' ? 1 : 0) + (h.suspendedFilter !== 'all' ? 1 : 0) + (sort !== 'none' ? 1 : 0)
  const busyLabel =
    h.syncProgress ? h.syncProgress
      : h.syncing ? `Syncing ${mpName(h.syncing)}…`
      : h.syncingFba ? 'Syncing FBA inventory…'
      : h.pushing ? 'Pushing quantities…'
      : h.refreshingAllPrices && h.priceProgress ? `Getting pricing… ${h.priceProgress.done}/${h.priceProgress.total}`
      : h.refreshingFiltered && h.filteredProgress ? `Refreshing filtered… ${h.filteredProgress.done}/${h.filteredProgress.total}`
      : null
  const bulkBarVisible = h.viewMode === 'mapped' && (h.selectedIds.size > 0 || !!h.templateJob)

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+96px)]">
      <MobileHeader
        title="Marketplace SKUs"
        right={<>
          <HeaderButton label="Add SKU" onClick={() => h.setShowForm(true)}><Plus size={22} /></HeaderButton>
          <HeaderButton label="Actions — sync, push, pricing, export, templates" onClick={() => setShowActions(true)} badge={busyLabel ? '•' : null}><MoreHorizontal size={22} /></HeaderButton>
        </>}
      >
        <HeaderSearch value={h.filterText} onChange={h.setFilterText} placeholder="Filter SKUs, ASIN, FNSKU, product…" />
      </MobileHeader>

      {/* Tabs + filter button */}
      <div className="bg-white border-b border-gray-200">
        {/* Wraps instead of scrolling so every tab (incl. Wholesale / FBA Only) is visible at 390px. */}
        <div className="flex flex-wrap gap-2 px-3 py-2.5">
          {TABS.map(t => (
            <Chip key={t.key} active={h.tab === t.key} onClick={() => h.setTab(t.key)}>
              {t.label}
              {h.counts[t.key] != null && <span className={clsx('text-[11px] px-1.5 rounded-full', h.tab === t.key ? 'bg-white/20' : 'bg-gray-100 text-gray-600')}>{h.counts[t.key]}</span>}
            </Chip>
          ))}
          {h.tab === 'amazon' && (
            <Chip active={h.fbaOnly} onClick={() => h.setFbaOnly(v => !v)} className={h.fbaOnly ? '!bg-blue-600 !border-blue-600' : ''}>
              FBA Only
              <span className={clsx('text-[11px] px-1.5 rounded-full', h.fbaOnly ? 'bg-white/20' : 'bg-gray-100 text-gray-600')}>
                {h.skus.filter(s => s.marketplace === 'amazon' && h.isFba(s)).length}
              </span>
            </Chip>
          )}
        </div>
        <div className="flex items-center gap-2 px-3 pb-2.5">
          <div className="flex-1">
            <Segmented
              value={h.viewMode}
              onChange={h.setViewMode}
              options={[
                { key: 'mapped', label: 'Mapped SKUs' },
                { key: 'synced', label: <>Synced{h.unmappedCount > 0 && <span className="text-[11px] bg-amber-100 text-amber-700 px-1.5 rounded-full">{h.unmappedCount}</span>}</> },
              ]}
            />
          </div>
          <button type="button" onClick={() => setShowFilters(true)}
            className={clsx('relative h-11 px-3 rounded-xl border inline-flex items-center gap-1.5 text-[13px] font-semibold',
              activeFilters ? 'border-amazon-blue text-amazon-blue bg-amazon-blue/5' : 'border-gray-300 text-gray-700 bg-white')}>
            <SlidersHorizontal size={16} /> Filter{activeFilters ? ` · ${activeFilters}` : ''}
          </button>
        </div>
      </div>

      <div className="px-3 pt-3 space-y-2.5">
        {busyLabel && (
          <div className="flex items-center gap-2 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2.5 text-[13px] font-medium text-orange-700">
            <Loader2 size={15} className="animate-spin shrink-0" /> {busyLabel}
          </div>
        )}
        {h.lastPushAt && (
          <p className="flex items-center gap-1.5 text-[12px] text-gray-500 px-1">
            <Upload size={13} className="text-green-500" /> Last Qty Push: <span className="font-medium text-gray-700">{h.lastPushAt.toLocaleString()}</span>
          </p>
        )}
        {h.viewMode === 'mapped' && !h.loading && h.filteredSkus.length > 0 && (
          <div className="flex items-center justify-between px-1">
            <div className="inline-flex items-center gap-2.5 h-10 text-[13px] font-semibold text-gray-700">
              <TapCheck checked={h.allVisibleSelected} onChange={h.toggleAllVisible} label="Select all filtered" />
              <span onClick={h.toggleAllVisible}>Select all ({h.filteredSkus.length})</span>
            </div>
            <span className="text-[12px] text-gray-500">{h.filteredSkus.length} SKU{h.filteredSkus.length === 1 ? '' : 's'}</span>
          </div>
        )}

        {h.loading ? (
          <div className="py-20 text-center text-sm text-gray-400"><Loader2 size={22} className="mx-auto animate-spin mb-2" />Loading…</div>
        ) : h.viewMode === 'mapped' ? (
          h.filteredSkus.length === 0 ? (
            <div className="py-16 text-center">
              <Tags size={36} className="mx-auto text-gray-300 mb-3" />
              <p className="text-sm font-medium text-gray-500">{h.filterText ? 'No SKUs match your filter' : 'No marketplace SKUs yet'}</p>
              {!h.filterText && !h.showForm && (
                <Btn tone="primary" className="mt-4" onClick={() => h.setShowForm(true)}><Plus size={16} /> Add your first marketplace SKU</Btn>
              )}
            </div>
          ) : (
            <>
              {h.pagedSkus.map(s => <SkuCard key={s.id} h={h} s={s} onShowQty={setQtyFor} />)}
              <Pager
                page={h.mainPage}
                totalPages={h.mainTotalPages}
                onPage={p => { h.setMainPage(p); window.scrollTo({ top: 0 }) }}
                rangeText={h.filteredSkus.length > h.MAIN_PAGE_SIZE
                  ? `${(h.mainPage - 1) * h.MAIN_PAGE_SIZE + 1}–${Math.min(h.mainPage * h.MAIN_PAGE_SIZE, h.filteredSkus.length)} of ${h.filteredSkus.length} SKUs`
                  : undefined}
              />
            </>
          )
        ) : (
          (h.unmappedListings.length === 0 && h.mappedListings.length === 0) ? (
            <div className="py-16 text-center">
              <RefreshCw size={36} className="mx-auto text-gray-300 mb-3" />
              <p className="text-sm font-medium text-gray-500">{h.filterText ? 'No listings match your filter' : 'No synced listings yet'}</p>
              {!h.filterText && <p className="mt-2 text-[13px] text-gray-400">Use Sync Amazon / Sync Back Market in the ⋯ menu to pull listings.</p>}
            </div>
          ) : (
            <>
              {h.pagedSyncedListings.map(l => !l.mskuId
                ? <UnmappedCard key={l.id} h={h} listing={l} />
                : <MappedListingCard key={l.id} h={h} listing={l} />)}
              <Pager
                page={h.syncPage}
                totalPages={h.syncTotalPages}
                onPage={p => { h.setSyncPage(p); window.scrollTo({ top: 0 }) }}
                rangeText={h.syncTotalPages > 1 ? `${h.syncPageStart + 1}–${Math.min(h.syncPageEnd, h.allSyncedListings.length)} of ${h.allSyncedListings.length} listings` : undefined}
              />
            </>
          )
        )}
      </div>

      {/* Floating feedback */}
      {(h.err || h.toast) && (
        <div className={clsx('fixed left-3 right-3 z-40 space-y-2', bulkBarVisible ? 'bottom-[calc(env(safe-area-inset-bottom)+84px)]' : 'bottom-[calc(env(safe-area-inset-bottom)+12px)]')}>
          {h.err && <div className="shadow-lg rounded-xl"><ErrorNote msg={h.err} onClose={clearErr} /></div>}
          {h.toast && <div className="shadow-lg rounded-xl"><SuccessNote msg={h.toast} onClose={clearToast} autoHideMs={4000} /></div>}
        </div>
      )}

      {/* Bulk bar */}
      {bulkBarVisible && (
        <div className="fixed left-0 right-0 bottom-0 z-30 bg-white border-t border-gray-200 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] px-3 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+10px)]">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-gray-900">{h.selectedIds.size} selected</p>
              {h.templateJob && <p className="text-[12px] text-gray-500 truncate">{templateJobText(h)}</p>}
            </div>
            <Btn onClick={() => h.setSelectedIds(new Set())} disabled={h.changingTemplate || h.assigningCalc}>Clear</Btn>
            <Btn tone="primary" onClick={() => setShowBulk(true)}>Bulk actions</Btn>
          </div>
        </div>
      )}

      {showActions && <ActionsSheet h={h} onClose={() => setShowActions(false)} />}
      {showFilters && <FiltersSheet h={h} onClose={() => setShowFilters(false)} />}
      {showBulk && <BulkSheet h={h} onClose={() => setShowBulk(false)} />}
      {h.showForm && <AddSkuSheet h={h} />}
      {qtyFor && <QtyBreakdownSheet b={qtyFor} onClose={() => setQtyFor(null)} />}
      {h.marginConfirm && (
        <TargetConfirmSheet t={h.marginConfirm} currentPrice={h.marginConfirm.row.price} saving={h.applyingMargin}
          onClose={() => h.setMarginConfirm(null)} onConfirm={h.applyTargetPrice} />
      )}
      {h.marginDetail && <MarginDetailSheet d={h.marginDetail} onClose={() => h.setMarginDetail(null)} />}
      {h.showTemplates && (
        <MSheet title="Calculation Templates" onClose={() => h.setShowTemplates(false)} full>
          <PhoneControls className="p-4">
            <CalculationTemplateManager onChanged={h.loadCalcTemplates} />
          </PhoneControls>
        </MSheet>
      )}
    </div>
  )
}

function templateJobText(h: H) {
  const j = h.templateJob
  if (!j) return ''
  return j.status === 'COMPLETED' ? `Shipping template: done — ${j.updated}/${j.total} updated`
    : j.status === 'FAILED' ? 'Shipping template: failed'
    : `Applying shipping template… ${j.processed}/${j.total}`
}

// ─── Mapped SKU card ─────────────────────────────────────────────────────────

function SkuCard({ h, s, onShowQty }: { h: H; s: MarketplaceSku; onShowQty: (b: QtyBreakdown) => void }) {
  const [more, setMore] = useState(false)
  const fba = h.isFba(s)
  const priced = s.marketplace === 'amazon' || s.marketplace === 'backmarket'
  const b = h.qtyMap[s.id]
  const tpl = h.templateById(s.calculationTemplateId)
  const avg = avgLandedCost(b)
  const atPrice = marginAtCurrentPrice(s, b, tpl)
  const strategy = h.showStrategyToggles(s)
  const selected = h.selectedIds.has(s.id)

  const strategySummary = [
    h.isTemplateRow(s) && (s.shippingTemplate ? `Ship: ${s.shippingTemplate}` : 'No ship template'),
    strategy && s.seeSaw && `SEE-SAW${s.seeSawActive ? ' (live)' : ''}`,
    strategy && s.isDefaultSku && 'Last-unit lean',
    strategy && s.simulList && 'SIMUL-LIST',
  ].filter(Boolean).join(' · ')

  return (
    <div className={clsx('rounded-2xl bg-white shadow-sm border overflow-hidden', selected ? 'border-amazon-blue ring-1 ring-amazon-blue' : fba ? 'border-blue-200' : 'border-gray-200')}>
      {/* Head */}
      <div className={clsx('px-3 pt-3 pb-2', fba && 'bg-blue-50/60')}>
        <div className="flex items-start gap-2.5">
          <div className="pt-0.5"><TapCheck checked={selected} onChange={() => h.toggleIdSelected(s.id)} label={`Select ${s.sellerSku}`} /></div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-mono text-[14px] font-bold text-gray-900 break-all">{s.sellerSku}</span>
              {s.suspended && <span className="inline-flex items-center gap-0.5 rounded bg-red-100 text-red-700 border border-red-200 px-1.5 py-0.5 text-[10px] font-bold uppercase"><Ban size={10} /> Suspended</span>}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap mt-1">
              <MarketplaceBadge m={s.marketplace} />
              {fba && <span className="inline-flex rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-semibold text-blue-700">FBA</span>}
              {priced && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium" title={s.listingStatus ? `${mpName(s.marketplace)}: ${s.listingStatus}` : 'Status unknown — refresh to fetch'}>
                  <span className={clsx('h-2 w-2 rounded-full', s.listingStatus === 'Active' ? 'bg-green-500' : s.listingStatus == null ? 'bg-gray-300' : 'bg-red-500')} />
                  <span className={s.listingStatus === 'Active' ? 'text-green-700' : s.listingStatus == null ? 'text-gray-400' : 'text-red-600'}>{s.listingStatus ?? 'Status —'}</span>
                </span>
              )}
            </div>
          </div>
        </div>
        {/* Product */}
        <div className="mt-2 pl-[38px]">
          <p className="text-[13px] text-gray-700"><span className="font-mono font-semibold">{s.product.sku}</span> <span className="text-gray-400">·</span> Grade {s.grade?.grade ?? '—'} <span className="text-gray-400">·</span> {s.itemCondition ?? '—'}</p>
          <p className="text-[12px] text-gray-500 line-clamp-2">{s.product.description}</p>
          <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-1 text-[12px] font-mono text-gray-500">
            {s.asin
              ? <a href={`https://www.amazon.com/dp/${s.asin}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-amazon-blue py-1">{s.asin}<ExternalLink size={11} /></a>
              : <span>{s.bmListingId ?? '—'}</span>}
            {s.fnsku && <span>FNSKU {s.fnsku}</span>}
            {!s.fnsku && s.marketplace === 'amazon' && s.accountId && fba && (
              <button type="button" disabled={h.fetchingFnskuIds.has(s.id)} onClick={() => h.handleFetchFnsku(s)}
                className="inline-flex items-center gap-1 h-8 rounded-lg bg-blue-50 border border-blue-200 px-2.5 text-[12px] font-sans font-semibold text-blue-700 disabled:opacity-50">
                {h.fetchingFnskuIds.has(s.id) ? <><RefreshCw size={12} className="animate-spin" /> Fetching…</> : 'Get FNSKU'}
              </button>
            )}
            <span className="font-sans" title={new Date(s.createdAt).toLocaleString()}>Created {new Date(s.createdAt).toLocaleDateString()}</span>
          </div>
        </div>
      </div>

      {/* Price + buy box */}
      <div className="grid grid-cols-2 border-t border-gray-100 divide-x divide-gray-100">
        <div className="px-3 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Price</p>
          {!priced ? (
            <p className="text-sm text-gray-300 mt-0.5">—</p>
          ) : h.editingPriceId === s.id ? (
            <div className="mt-1 space-y-1.5">
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 text-base">$</span>
                <input
                  ref={h.priceInputRef}
                  type="number" inputMode="decimal" step="0.01" min="0.01"
                  value={h.priceEditValue}
                  onChange={e => { h.setPriceEditValue(e.target.value); h.setPriceError(null) }}
                  onKeyDown={e => { if (e.key === 'Enter') h.savePrice(s); if (e.key === 'Escape') h.cancelPriceEdit() }}
                  autoFocus
                  className={clsx(inputCls, 'pl-6 font-mono', h.priceError && 'border-red-300 focus:ring-red-300')}
                />
              </div>
              {h.priceError && <p className="text-[12px] text-red-600">{h.priceError}</p>}
              <div className="flex gap-1.5">
                <Btn tone="success" className="flex-1 !px-2" onClick={() => h.savePrice(s)}><Check size={16} /> Push</Btn>
                <Btn className="!px-3" onClick={h.cancelPriceEdit} aria-label="Cancel"><X size={16} /></Btn>
              </div>
              <p className="text-[11px] text-gray-400">Pushes to {mpName(s.marketplace)}{s.minPrice != null || s.maxPrice != null ? ` · min ${money(s.minPrice)} / max ${money(s.maxPrice)}` : ''}</p>
            </div>
          ) : h.savingPriceId === s.id ? (
            <Loader2 size={18} className="animate-spin text-gray-400 mt-1.5" />
          ) : (
            <div className="flex items-center gap-1 mt-0.5">
              <button type="button" onClick={() => h.startPriceEdit(s)} className="inline-flex items-center gap-1.5 min-h-[40px] font-mono text-lg font-bold text-gray-900 active:text-amazon-blue">
                {s.price != null ? `$${parseFloat(s.price).toFixed(2)}` : '—'} <Pencil size={13} className="text-gray-400" />
              </button>
              <button type="button" onClick={() => h.refreshPrice(s)} disabled={h.refreshingPriceId === s.id}
                aria-label={fba ? 'Pull live price + FBA inventory from Amazon' : `Pull live price from ${mpName(s.marketplace)}`}
                className="ml-auto w-10 h-10 flex items-center justify-center rounded-xl text-gray-500 active:bg-gray-100 disabled:opacity-50">
                <RefreshCw size={16} className={clsx(h.refreshingPriceId === s.id && 'animate-spin')} />
              </button>
            </div>
          )}
        </div>
        <div className="px-3 py-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{s.marketplace === 'backmarket' ? 'BackBox' : 'Buy Box'}</p>
          {s.marketplace === 'amazon' ? (
            s.buyBoxPrice != null ? (
              <div className="mt-0.5">
                <p className={clsx('font-mono text-base font-bold', s.buyBoxSeller === 'You' ? 'text-green-700' : 'text-gray-800')}>${Number(s.buyBoxPrice).toFixed(2)}</p>
                <div className="flex items-center gap-1 flex-wrap text-[12px]">
                  {s.buyBoxSeller && <span className={s.buyBoxSeller === 'You' ? 'text-green-600 font-semibold' : 'text-gray-500'}>{s.buyBoxSeller}</span>}
                  {s.buyBoxIsPrime && <span className="px-1 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-700">prime</span>}
                  {s.buyBoxFulfillment && <span className={clsx('px-1 py-0.5 rounded text-[10px] font-semibold', s.buyBoxFulfillment === 'FBA' ? 'bg-purple-100 text-purple-700' : 'bg-gray-200 text-gray-600')}>{s.buyBoxFulfillment}</span>}
                </div>
              </div>
            ) : <p className="text-sm text-gray-300 mt-0.5">—</p>
          ) : s.marketplace === 'backmarket' ? (
            s.backboxPrice != null ? (
              <div className="mt-0.5">
                <p className={clsx('font-mono text-base font-bold', s.backboxWon ? 'text-green-700' : 'text-gray-800')}>${Number(s.backboxPrice).toFixed(2)} {s.backboxWon && <span className="text-green-600 text-sm">✓ yours</span>}</p>
                {!s.backboxWon && s.backboxPriceToWin != null && <p className="text-[12px] text-amber-700">to win <span className="font-mono font-semibold">${Number(s.backboxPriceToWin).toFixed(2)}</span></p>}
              </div>
            ) : <p className="text-sm text-gray-300 mt-0.5">—</p>
          ) : <p className="text-sm text-gray-300 mt-0.5">—</p>}
        </div>
      </div>

      {/* Qty */}
      <div className="border-t border-gray-100 px-3 py-2.5">
        {fba ? (
          <div className="grid grid-cols-5 gap-1 text-center">
            {([
              ['Avail', s.fbaAvailableQty, 'FBA fulfillable (available) quantity from Amazon'],
              ['FC Xfer', s.fbaTransferQty, 'Units in transfer between Amazon fulfillment centers'],
              ['Rsvd', s.fbaReservedQty, 'Total reserved by Amazon'],
              ['Inbound', s.fbaInboundQty, 'Units inbound to Amazon from our shipments'],
            ] as const).map(([k, v, t]) => (
              <div key={k} title={t}>
                <p className="text-[10px] font-semibold uppercase text-gray-400">{k}</p>
                <p className="font-mono text-[15px] text-gray-800">{v ?? <span className="text-gray-300">—</span>}</p>
              </div>
            ))}
            {(() => {
              const parts = [s.fbaAvailableQty, s.fbaTransferQty, s.fbaReservedQty, s.fbaInboundQty]
              const total = parts.some(p => p != null) ? parts.reduce((sum: number, p) => sum + (p ?? 0), 0) : null
              return (
                <div className="rounded-lg bg-gray-100" title="Total = Available + FC Transfer + Reserved + Inbound">
                  <p className="text-[10px] font-bold uppercase text-gray-500">Total</p>
                  <p className="font-mono text-[15px] font-bold text-gray-900">{total ?? <span className="text-gray-300">—</span>}</p>
                </div>
              )
            })()}
          </div>
        ) : (
          <div className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-x-3 gap-y-1">
            <div>
              <p className="text-[10px] font-semibold uppercase text-gray-400">Sync</p>
              <Switch checked={s.syncQty} onChange={() => h.handleToggleSyncQty(s.id, s.syncQty)} disabled={h.togglingIds.has(s.id)} label="Sync qty to marketplace" />
            </div>
            <div>
              <p className="text-[10px] font-semibold uppercase text-gray-400">Max</p>
              <input
                type="number" inputMode="numeric" min={0} placeholder="—"
                disabled={!s.syncQty}
                defaultValue={s.maxQty ?? ''}
                key={`${s.id}-${s.maxQty}`}
                onBlur={e => h.saveMaxQty(s, e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                aria-label="Max qty cap"
                className={clsx(inputCls, '!h-10 !w-20 text-center font-mono')}
              />
            </div>
            <div className="text-center">
              <p className="text-[10px] font-semibold uppercase text-gray-400" title="Ready-for-sale finished-goods on-hand">RFS</p>
              <p className="font-mono text-[15px] text-gray-800 leading-10">{b ? b.readyForSale : <span className="text-gray-300">—</span>}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] font-semibold uppercase text-gray-400">Push</p>
              {s.suspended ? (
                <p className="inline-flex items-center gap-1 text-[12px] font-bold text-red-600 leading-10"><Ban size={12} /> 0</p>
              ) : s.syncQty && b ? (
                <button type="button" onClick={() => onShowQty(b)} className="inline-flex items-center gap-1 h-10 px-2.5 rounded-lg bg-blue-50 font-mono text-[15px] font-bold text-blue-700 active:bg-blue-100" aria-label="Show qty breakdown">
                  {b.pushing}
                  {b.groupSize > 1 && <span className="text-[11px] font-sans font-medium text-purple-500">{h.groupPosMap.get(s.id) ?? 1}/{b.groupSize}</span>}
                </button>
              ) : <p className="text-gray-300 leading-10">—</p>}
            </div>
            {s.syncQty && b && b.groupSize > 1 && !s.suspended && (
              <button type="button" onClick={() => h.handleSetDefaultSku(s.id, !s.isDefaultSku)}
                className={clsx('col-span-4 justify-self-end inline-flex items-center gap-1 h-9 px-2.5 rounded-lg text-[12px] font-semibold border',
                  s.isDefaultSku ? 'bg-yellow-50 border-yellow-300 text-yellow-700' : 'bg-white border-gray-200 text-gray-500')}>
                <Star size={13} className={s.isDefaultSku ? 'fill-yellow-400 text-yellow-500' : ''} />
                {s.isDefaultSku ? 'Default SKU (gets buffer qty)' : 'Set as default SKU'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Margin & strategy (expandable) */}
      <button type="button" onClick={() => setMore(v => !v)} className="w-full flex items-center gap-2 border-t border-gray-100 px-3 min-h-[44px] text-left active:bg-gray-50">
        <span className="text-[12px] font-semibold text-gray-700">Margin & strategy</span>
        <span className="flex-1 min-w-0 truncate text-[12px] text-gray-500">
          {[tpl?.name, atPrice && `${atPrice.m.toFixed(1)}% @ price`, s.targetMarginPct != null && `target ${s.targetMarginPct}%`, strategySummary].filter(Boolean).join(' · ') || '—'}
        </span>
        <ChevronDown size={16} className={clsx('text-gray-400 transition-transform shrink-0', more && 'rotate-180')} />
      </button>
      {more && (
        <div className="px-3 pb-3 space-y-3 bg-gray-50/60 border-t border-gray-100 pt-3">
          {/* Margin */}
          <div className="space-y-1.5">
            {priced && (
              <Field label="Calculation template">
                <select value={s.calculationTemplateId ?? ''} onChange={e => h.handleSetTemplate(s.id, e.target.value || null)} className={selectCls}>
                  <option value="">— template —</option>
                  {h.calcTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </Field>
            )}
            <KV k="Avg landed cost">
              {avg ? <span className="font-mono" title={`Unit $${avg.unit.toFixed(2)} + cost code $${avg.code.toFixed(2)}`}>${avg.cost.toFixed(2)} <span className="text-[11px] text-gray-400">(${avg.unit.toFixed(2)} + ${avg.code.toFixed(2)})</span></span> : <span className="text-gray-300">—</span>}
            </KV>
            <div className="flex items-center justify-between gap-3">
              <span className="text-[12px] text-gray-500">Target margin</span>
              {priced ? <TargetMargin h={h} s={s} /> : <span className="text-gray-300">—</span>}
            </div>
            <KV k="Margin @ current price">
              {atPrice ? (
                <button type="button" onClick={() => h.setMarginDetail(atPrice.detail)}
                  className={clsx('inline-flex items-center h-9 px-2.5 rounded-lg bg-white border font-mono text-sm font-bold', atPrice.m < 0 ? 'text-red-600 border-red-200' : atPrice.m < 10 ? 'text-amber-600 border-amber-200' : 'text-emerald-700 border-emerald-200')}>
                  {atPrice.m.toFixed(1)}% ›
                </button>
              ) : <span className="text-gray-300">—</span>}
            </KV>
          </div>
          {/* Strategy */}
          {(h.isTemplateRow(s) || strategy) && (
            <div className="space-y-1.5 border-t border-gray-200 pt-3">
              {h.isTemplateRow(s) && (
                <Field label="Shipping template (FBM)">
                  <select
                    value={s.shippingTemplate ?? ''}
                    disabled={h.changingTemplate}
                    onChange={e => { const v = e.target.value; if (v && v !== s.shippingTemplate) h.changeTemplates([s.sellerSku], v, h.accountIdFor(s)) }}
                    className={selectCls}
                  >
                    {!s.shippingTemplate && <option value="">— shipping template —</option>}
                    {s.shippingTemplate && !h.shippingTemplates.includes(s.shippingTemplate) && <option value={s.shippingTemplate}>{s.shippingTemplate}</option>}
                    {h.shippingTemplates.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                </Field>
              )}
              {strategy && (
                <>
                  <div className="flex items-center justify-between gap-3 min-h-[44px]">
                    <div>
                      <p className="text-[13px] font-semibold text-gray-800">SEE-SAW {s.seeSaw && s.seeSawActive && <span className="ml-1 rounded-full bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-700">LIVE</span>}</p>
                      <p className="text-[11px] text-gray-500">Last unit alternates between marketplaces every 12h</p>
                    </div>
                    <Switch checked={s.seeSaw} onChange={() => h.handleSetSeeSaw(s.id, !s.seeSaw)} label="SEE-SAW" color="bg-purple-500" />
                  </div>
                  <div className="flex items-center justify-between gap-3 min-h-[44px]">
                    <div>
                      <p className="text-[13px] font-semibold text-gray-800">Last-Unit Lean</p>
                      <p className="text-[11px] text-gray-500">Last unit leans to this {mpName(s.marketplace)} SKU</p>
                    </div>
                    <Switch checked={s.isDefaultSku} onChange={() => h.handleSetDefaultSku(s.id, !s.isDefaultSku)} label="Last-Unit Lean" color="bg-amazon-blue" />
                  </div>
                  <div className="flex items-center justify-between gap-3 min-h-[44px]">
                    <div>
                      <p className="text-[13px] font-semibold text-gray-800">SIMUL-LIST</p>
                      <p className="text-[11px] text-gray-500">Last unit listed on all marketplaces at once</p>
                    </div>
                    <Switch checked={s.simulList} onChange={() => h.handleSetSimulList(s.id, !s.simulList)} label="SIMUL-LIST" color="bg-teal-500" />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Row actions */}
      <div className="flex items-center gap-2 border-t border-gray-100 px-3 py-2">
        {priced && (
          <Btn tone={s.suspended ? 'dangerOutline' : 'secondary'} className="flex-1 !h-10 !text-[13px]" disabled={h.togglingIds.has(s.id)}
            onClick={() => h.handleToggleSuspend(s.id, s.suspended)}>
            <Ban size={15} /> {s.suspended ? 'Suspended — Resume' : 'Suspend'}
          </Btn>
        )}
        <Btn className="!h-10 !text-[13px] !text-red-600 ml-auto" disabled={h.deletingId === s.id}
          onClick={() => { if (window.confirm(`Delete mapping ${s.sellerSku}?`)) h.handleDelete(s.id) }}>
          {h.deletingId === s.id ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />} Delete
        </Btn>
      </div>
    </div>
  )
}

/** Target margin % input + computed target price (tap → confirm sheet). Same rules as the desktop cell. */
function TargetMargin({ h, s }: { h: H; s: MarketplaceSku }) {
  const { margin, fees, avgUnitCost, avgCostCode, inStock, target } = targetMarginState(s, h.templateById(s.calculationTemplateId), h.qtyMap[s.id])
  return (
    <div className="flex items-center gap-2">
      <div className="relative">
        <input
          type="number" inputMode="decimal" step="0.5" min={0} max={95}
          defaultValue={s.targetMarginPct ?? ''}
          key={`${s.id}-${s.targetMarginPct ?? ''}`}
          placeholder="—"
          disabled={!fees || !inStock}
          onBlur={e => { const raw = e.target.value.trim(); h.handleSetTargetMargin(s.id, raw === '' ? null : parseFloat(raw)) }}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          aria-label="Target net margin %"
          className={clsx(inputCls, '!h-10 !w-20 text-center font-mono pr-6')}
        />
        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-gray-400">%</span>
      </div>
      {!fees ? (
        <span className="text-[11px] text-gray-400 w-24">no template</span>
      ) : !inStock ? (
        <span className="text-[11px] text-gray-400 w-24">no RFS stock</span>
      ) : margin != null ? (
        avgUnitCost == null ? <span className="text-[11px] text-gray-400 w-24">no cost</span>
          : target == null ? <span className="text-[11px] text-red-500 w-24">unreachable</span>
          : (
            <button type="button" onClick={() => h.setMarginConfirm({ row: s, avgUnitCost, avgCostCode, fees, margin, target })}
              className="inline-flex items-center h-10 px-2.5 rounded-lg bg-emerald-50 border border-emerald-200 font-mono text-sm font-bold text-emerald-700 active:bg-emerald-100">
              ${target.toFixed(2)} ›
            </button>
          )
      ) : <span className="w-24" />}
    </div>
  )
}

// ─── Synced listings ─────────────────────────────────────────────────────────

function UnmappedCard({ h, listing }: { h: H; listing: MarketplaceListing }) {
  const [product, setProduct] = useState<ProductSearchResult | null>(null)
  const [gradeId, setGradeId] = useState('')
  const [mapping, setMapping] = useState(false)
  // Same request the desktop InlineMappingRow makes.
  async function handleMap() {
    if (!product) { h.setErr('Select a product first'); return }
    setMapping(true)
    try {
      await apiPost('/api/marketplace-skus/map', { listingId: listing.id, productId: product.id, gradeId: gradeId || null })
      h.loadAll()
    } catch (e: unknown) {
      h.setErr(e instanceof Error ? e.message : 'Mapping failed')
    } finally {
      setMapping(false)
    }
  }
  return (
    <div className="rounded-2xl bg-amber-50/50 border border-amber-200 shadow-sm p-3 space-y-2.5">
      <ListingHead listing={listing} badge={<span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-700">Unmapped</span>} />
      {listing.title && <p className="text-[12px] text-gray-600 line-clamp-2">{listing.title}</p>}
      <ProductPicker<ProductSearchResult> selected={product} onSelect={setProduct} onClear={() => setProduct(null)} placeholder="Search product to map…" />
      <div className="flex gap-2">
        <select value={gradeId} onChange={e => setGradeId(e.target.value)} disabled={!product || h.grades.length === 0} className={clsx(selectCls, 'flex-1')} aria-label="Grade">
          <option value="">No grade</option>
          {h.grades.map(g => <option key={g.id} value={g.id}>{g.grade}</option>)}
        </select>
        <Btn tone="primary" onClick={handleMap} disabled={mapping || !product} busy={mapping}>{!mapping && <Link2 size={16} />} Map</Btn>
      </div>
    </div>
  )
}

function MappedListingCard({ h, listing }: { h: H; listing: MarketplaceListing }) {
  return (
    <div className="rounded-2xl bg-white border border-gray-200 shadow-sm p-3 space-y-1.5">
      <ListingHead listing={listing} badge={<span className="rounded-full px-2 py-0.5 text-[11px] font-semibold bg-green-100 text-green-700">Mapped</span>} />
      <p className="text-[13px] text-gray-700">
        <span className="font-mono font-semibold">{listing.msku?.product.sku}</span>
        {listing.msku?.grade && <span className="text-gray-400"> ({listing.msku.grade.grade})</span>}
      </p>
      <p className="text-[12px] text-gray-500 line-clamp-2">{listing.msku?.product.description}</p>
      <div className="flex justify-end">
        <Btn className="!h-10 !text-[13px] !text-red-600" disabled={!listing.msku || h.deletingId === listing.msku?.id}
          onClick={() => { if (listing.msku && window.confirm(`Unlink ${listing.sellerSku} from ${listing.msku.product.sku}?`)) h.handleDelete(listing.msku.id) }}>
          <Unlink size={15} /> Unlink mapping
        </Btn>
      </div>
    </div>
  )
}

function ListingHead({ listing, badge }: { listing: MarketplaceListing; badge: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="font-mono text-[14px] font-bold text-gray-900 break-all">{listing.sellerSku}</span>
        {badge}
      </div>
      <div className="flex items-center gap-1.5 flex-wrap mt-1">
        <MarketplaceBadge m={listing.marketplace} />
        <ChannelBadge channel={listing.fulfillmentChannel} />
        <span className="font-mono text-[11px] text-gray-500">Acct {listing.accountId ?? '—'}</span>
      </div>
    </div>
  )
}

// ─── Sheets ──────────────────────────────────────────────────────────────────

function ActionsSheet({ h, onClose }: { h: H; onClose: () => void }) {
  const n = h.filteredSkus.length
  const tile = 'flex flex-col items-start gap-1.5 rounded-2xl border p-3 min-h-[76px] text-left active:scale-[0.98] transition disabled:opacity-50'
  return (
    <MSheet title="Actions" subtitle="Sync, push, pricing & tools" onClose={onClose}>
      <div className="p-3 grid grid-cols-2 gap-2.5">
        <button type="button" className={clsx(tile, 'border-orange-200 bg-orange-50 text-orange-700')} disabled={h.syncing !== null} onClick={() => h.handleSync('amazon')}>
          <RefreshCw size={20} className={clsx(h.syncing === 'amazon' && 'animate-spin')} />
          <span className="text-[13px] font-bold">Sync Amazon</span>
        </button>
        <button type="button" className={clsx(tile, 'border-green-200 bg-green-50 text-green-700')} disabled={h.syncing !== null} onClick={() => h.handleSync('backmarket')}>
          <RefreshCw size={20} className={clsx(h.syncing === 'backmarket' && 'animate-spin')} />
          <span className="text-[13px] font-bold">Sync Back Market</span>
        </button>
        <button type="button" className={clsx(tile, 'border-blue-200 bg-blue-50 text-blue-700')} disabled={h.syncing !== null || h.syncingFba} onClick={h.handleSyncFbaInventory}>
          <Package size={20} className={clsx(h.syncingFba && 'animate-pulse')} />
          <span className="text-[13px] font-bold">{h.syncingFba ? 'Syncing FBA…' : 'Sync FBA'}</span>
        </button>
        <button type="button" className={clsx(tile, 'border-blue-200 bg-blue-50 text-blue-700')} disabled={h.pushing} onClick={h.handlePushQty}>
          <Upload size={20} className={clsx(h.pushing && 'animate-pulse')} />
          <span className="text-[13px] font-bold">{h.pushing ? 'Pushing…' : 'Push Qty'}</span>
          <span className="text-[11px] opacity-80">to all marketplaces</span>
        </button>
        <button type="button" className={clsx(tile, 'border-amazon-blue/30 bg-amazon-blue/5 text-amazon-blue')} disabled={h.refreshingAllPrices} onClick={h.refreshAllPrices}>
          <DollarSign size={20} className={clsx(h.refreshingAllPrices && 'animate-pulse')} />
          <span className="text-[13px] font-bold">{h.refreshingAllPrices && h.priceProgress ? `Pricing… ${h.priceProgress.done}/${h.priceProgress.total}` : 'Get Pricing'}</span>
          <span className="text-[11px] opacity-80">live price, all Amazon SKUs</span>
        </button>
        <button type="button" className={clsx(tile, 'border-amazon-blue/30 bg-amazon-blue/5 text-amazon-blue')} disabled={h.refreshingFiltered || n === 0} onClick={h.refreshFilteredPricing}>
          <RefreshCw size={20} className={clsx(h.refreshingFiltered && 'animate-spin')} />
          <span className="text-[13px] font-bold">{h.refreshingFiltered && h.filteredProgress ? `Refreshing… ${h.filteredProgress.done}/${h.filteredProgress.total}` : `Refresh Filtered${n ? ` (${n})` : ''}`}</span>
          <span className="text-[11px] opacity-80">price + buy box</span>
        </button>
        <button type="button" className={clsx(tile, 'border-gray-200 bg-white text-gray-700')} disabled={n === 0} onClick={h.exportFilteredCsv}>
          <Download size={20} />
          <span className="text-[13px] font-bold">{`Export CSV${n ? ` (${n})` : ''}`}</span>
          <span className="text-[11px] opacity-80">current filter</span>
        </button>
        <button type="button" className={clsx(tile, 'border-gray-200 bg-white text-gray-700')} onClick={() => { onClose(); h.setShowTemplates(true) }}>
          <Tags size={20} />
          <span className="text-[13px] font-bold">Templates</span>
          <span className="text-[11px] opacity-80">calculation templates</span>
        </button>
        <button type="button" className={clsx(tile, 'border-gray-200 bg-white text-gray-700')} disabled={h.clearingTargets} onClick={h.clearUnpushedTargets}>
          <Eraser size={20} />
          <span className="text-[13px] font-bold">Clear Targets</span>
          <span className="text-[11px] opacity-80">unpushed target margins</span>
        </button>
        <button type="button" className={clsx(tile, 'border-amazon-blue bg-amazon-blue text-white')} onClick={() => { onClose(); h.setShowForm(true) }}>
          <Plus size={20} />
          <span className="text-[13px] font-bold">Add SKU</span>
        </button>
      </div>
      {(h.syncProgress || h.lastPushAt) && (
        <div className="px-4 pb-4 space-y-1 text-[12px] text-gray-500">
          {h.syncProgress && <p className="flex items-center gap-1.5 text-orange-600 font-medium"><Loader2 size={13} className="animate-spin" /> {h.syncProgress}</p>}
          {h.lastPushAt && <p>Last Qty Push: <span className="font-medium text-gray-700">{h.lastPushAt.toLocaleString()}</span></p>}
        </div>
      )}
    </MSheet>
  )
}

function FiltersSheet({ h, onClose }: { h: H; onClose: () => void }) {
  return (
    <MSheet title="Filter & sort" onClose={onClose}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={() => { h.setGradeFilter('all'); h.setStatusFilter('all'); h.setSuspendedFilter('all'); applySort(h, 'none') }}>Reset</Btn>
        <Btn tone="primary" className="flex-1" onClick={onClose}>Show {h.filteredSkus.length} SKU{h.filteredSkus.length === 1 ? '' : 's'}</Btn>
      </div>}>
      <div className="p-4 space-y-4">
        <Field label="Grade">
          <select value={h.gradeFilter} onChange={e => h.setGradeFilter(e.target.value)} className={selectCls}>
            <option value="all">All grades</option>
            <option value="none">No grade</option>
            {h.grades.map(g => <option key={g.id} value={g.id}>Grade {g.grade}</option>)}
          </select>
        </Field>
        <Field label="Listing status" hint="Amazon + Back Market listings">
          <select value={h.statusFilter} onChange={e => h.setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')} className={selectCls}>
            <option value="all">All statuses</option>
            <option value="active">Active only</option>
            <option value="inactive">Inactive only</option>
          </select>
        </Field>
        <Field label="Suspended">
          <select value={h.suspendedFilter} onChange={e => h.setSuspendedFilter(e.target.value as 'all' | 'suspended' | 'notsuspended')} className={selectCls}>
            <option value="all">All listings</option>
            <option value="suspended">Suspended only</option>
            <option value="notsuspended">Not suspended</option>
          </select>
        </Field>
        <Field label="Sort (mapped SKUs)">
          <select value={currentSort(h)} onChange={e => applySort(h, e.target.value as SortOpt)} className={selectCls}>
            {(Object.keys(SORT_LABELS) as SortOpt[]).map(k => <option key={k} value={k}>{SORT_LABELS[k]}</option>)}
          </select>
        </Field>
        {h.tab === 'amazon' && (
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-gray-700">FBA only</span>
            <Switch checked={h.fbaOnly} onChange={() => h.setFbaOnly(v => !v)} label="FBA only" color="bg-blue-600" />
          </div>
        )}
      </div>
    </MSheet>
  )
}

function BulkSheet({ h, onClose }: { h: H; onClose: () => void }) {
  const n = h.selectedIds.size
  const fbm = h.selectedFbmSkus.length
  return (
    <MSheet title={`${n} SKU${n === 1 ? '' : 's'} selected`} subtitle={h.templateJob ? templateJobText(h) : 'Bulk actions'} onClose={onClose}
      footer={<Btn className="w-full" onClick={() => { h.setSelectedIds(new Set()); onClose() }} disabled={h.changingTemplate || h.assigningCalc}>Clear selection</Btn>}>
      <div className="p-4 space-y-5">
        <section className="space-y-2">
          <h4 className="text-[13px] font-bold text-gray-800">Calculation template <span className="font-normal text-gray-500">— all selected</span></h4>
          <select value={h.bulkCalcTemplate} onChange={e => h.setBulkCalcTemplate(e.target.value)} disabled={h.assigningCalc} className={selectCls}>
            <option value="">Choose template…</option>
            <option value="__none__">— None (clear) —</option>
            {h.calcTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <Btn tone="primary" className="w-full" busy={h.assigningCalc} disabled={h.assigningCalc || !h.bulkCalcTemplate || n === 0}
            onClick={() => h.bulkAssignCalcTemplate(Array.from(h.selectedIds), h.bulkCalcTemplate === '__none__' ? null : h.bulkCalcTemplate)}>
            {!h.assigningCalc && <Tags size={16} />} Assign to {n}
          </Btn>
        </section>

        {fbm > 0 && (
          <section className="space-y-2">
            <h4 className="text-[13px] font-bold text-gray-800">Shipping template <span className="font-normal text-gray-500">— {fbm} FBM Amazon</span></h4>
            <select value={h.bulkTemplate} onChange={e => h.setBulkTemplate(e.target.value)} disabled={h.changingTemplate} className={selectCls}>
              <option value="">Choose template…</option>
              {h.shippingTemplates.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <Btn className="w-full !border-amazon-blue !text-amazon-blue" busy={h.changingTemplate} disabled={h.changingTemplate || !h.bulkTemplate || fbm === 0}
              onClick={() => h.changeTemplates(h.selectedFbmSkus, h.bulkTemplate, h.activeAccountId)}>
              {!h.changingTemplate && <Tags size={16} />} Apply to {fbm}
            </Btn>
          </section>
        )}

        <section className="space-y-2">
          <h4 className="text-[13px] font-bold text-gray-800">Suspend / resume <span className="font-normal text-gray-500">— Amazon & Back Market</span></h4>
          <div className="flex gap-2">
            <Btn tone="dangerOutline" className="flex-1" busy={h.bulkSuspending} disabled={h.bulkSuspending || n === 0} onClick={() => h.bulkSetSuspended(true)}>{!h.bulkSuspending && <Ban size={16} />} Suspend</Btn>
            <Btn className="flex-1 !border-emerald-300 !text-emerald-700" disabled={h.bulkSuspending || n === 0} onClick={() => h.bulkSetSuspended(false)}><Check size={16} /> Resume</Btn>
          </div>
        </section>

        <section className="space-y-2">
          <h4 className="text-[13px] font-bold text-gray-800">Delete mappings</h4>
          <Btn tone="danger" className="w-full" busy={h.bulkDeleting} disabled={h.bulkDeleting || n === 0} onClick={h.bulkDelete}>{!h.bulkDeleting && <Trash2 size={16} />} Delete selected</Btn>
        </section>
      </div>
    </MSheet>
  )
}

function AddSkuSheet({ h }: { h: H }) {
  return (
    <MSheet title="Add marketplace SKU" onClose={() => h.setShowForm(false)}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={() => h.setShowForm(false)}>Cancel</Btn>
        <Btn tone="primary" className="flex-1" onClick={h.handleAdd} disabled={h.adding} busy={h.adding}>{h.adding ? 'Adding…' : 'Add SKU'}</Btn>
      </div>}>
      <div className="p-4 space-y-4">
        {h.err && <ErrorNote msg={h.err} onClose={() => h.setErr('')} />}
        <Field label="Product" required>
          <ProductPicker<ProductSearchResult> selected={h.selectedProduct} onSelect={h.setSelectedProduct} onClear={() => h.setSelectedProduct(null)} placeholder="Search products…" />
        </Field>
        <Field label="Grade">
          <select value={h.formGradeId} onChange={e => h.setFormGradeId(e.target.value)} disabled={!h.selectedProduct} className={selectCls}>
            <option value="">— No grade —</option>
            {h.grades.map(g => <option key={g.id} value={g.id}>{g.grade}</option>)}
          </select>
        </Field>
        <Field label="Marketplace" required>
          <select value={h.formMarketplace} onChange={e => h.setFormMarketplace(e.target.value)} className={selectCls}>
            <option value="amazon">Amazon</option>
            <option value="backmarket">Back Market</option>
            <option value="wholesale">Wholesale</option>
          </select>
        </Field>
        <Field label="Account ID">
          <input type="text" value={h.formAccountId} onChange={e => h.setFormAccountId(e.target.value)} placeholder="optional" autoCapitalize="off" autoCorrect="off" className={inputCls + ' font-mono'} />
        </Field>
        <Field label="Seller SKU" required>
          <input type="text" value={h.formSellerSku} onChange={e => h.setFormSellerSku(e.target.value)} placeholder="IP14P-128-BLK-A" autoCapitalize="characters" autoCorrect="off" className={inputCls + ' font-mono'} />
        </Field>
      </div>
    </MSheet>
  )
}

/** Tap version of the desktop Push-qty hover tooltip. */
function QtyBreakdownSheet({ b, onClose }: { b: QtyBreakdown; onClose: () => void }) {
  return (
    <MSheet title="Qty breakdown" subtitle={`Pushing ${b.pushing}`} onClose={onClose}>
      <div className="p-4">
        <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 px-3">
          <KV k="On Hand"><span className="font-mono">{b.onHand}</span></KV>
          {b.reserved > 0 && <KV k="Reserved"><span className="font-mono text-amber-600">-{b.reserved}</span></KV>}
          {b.pendingOrders > 0 && <KV k="Pending Orders (Amazon)"><span className="font-mono text-red-600">-{b.pendingOrders}</span></KV>}
          {b.pendingPayment > 0 && <KV k="Pending Payment (Amazon)"><span className="font-mono text-amber-600">-{b.pendingPayment}</span></KV>}
          {b.inbound > 0 && <KV k="Presell Qty (inbound)"><span className="font-mono text-sky-600">+{b.inbound}</span></KV>}
          {b.inboundPendingDeduct > 0 && <KV k="Pending vs presell"><span className="font-mono text-amber-600">-{b.inboundPendingDeduct}</span></KV>}
          {b.inboundAmazonPendingDeduct > 0 && <KV k="Amazon Pending vs presell"><span className="font-mono text-amber-600">-{b.inboundAmazonPendingDeduct}</span></KV>}
          <KV k={<span className="font-semibold text-gray-700">Available</span>}><span className="font-mono font-bold">{b.available}</span></KV>
          {b.maxQty != null && <KV k="Max Cap"><span className="font-mono text-orange-600">{b.maxQty}</span></KV>}
          {b.groupSize > 1 && <KV k="Split"><span className="font-mono text-purple-600">{b.splitPct}% ({b.groupSize} SKUs)</span></KV>}
          {b.lowStockBuffer && <KV k="Low Stock Buffer"><span className="font-mono text-orange-600">{b.isDefaultSku || b.groupSize <= 1 ? 'cap 1' : '→ default SKU'}</span></KV>}
          {(b.pushing !== b.available || b.groupSize > 1) && <KV k={<span className="font-semibold text-gray-700">Pushing</span>}><span className="font-mono font-bold text-green-700">{b.pushing}</span></KV>}
        </div>
      </div>
    </MSheet>
  )
}

function TargetConfirmSheet({ t, currentPrice, saving, onClose, onConfirm }: { t: MarginTarget; currentPrice: string | null; saving: boolean; onClose: () => void; onConfirm: () => void }) {
  const b = breakdownAtPrice(t.target, t.avgUnitCost, t.avgCostCode, t.fees)
  const cur = currentPrice != null ? `$${parseFloat(currentPrice).toFixed(2)}` : '—'
  return (
    <MSheet title="Apply target-margin price" subtitle={t.row.sellerSku} onClose={onClose} z={60}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={onClose} disabled={saving}>Cancel</Btn>
        <Btn tone="success" className="flex-[2]" onClick={onConfirm} disabled={saving} busy={saving}>{!saving && <Check size={16} />} Confirm & push ${t.target.toFixed(2)}</Btn>
      </div>}>
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-center gap-3 text-lg">
          <span className="text-gray-500">{cur}</span><span className="text-gray-400">→</span>
          <span className="font-bold text-emerald-700">${t.target.toFixed(2)}</span>
          <span className="text-[12px] text-gray-400">on {mpName(t.row.marketplace === 'backmarket' ? 'backmarket' : 'amazon')}</span>
        </div>
        <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 px-3">
          <KV k="Avg unit cost"><span className="font-mono">${b.avgUnitCost.toFixed(2)}</span></KV>
          <KV k="Cost code"><span className="font-mono">${b.avgCostCode.toFixed(2)}</span></KV>
          <KV k={`Commission (${b.commissionPct}%)`}><span className="font-mono">${b.commission.toFixed(2)}</span></KV>
          <KV k="Shipping (preset)"><span className="font-mono">${b.shipping.toFixed(2)}</span></KV>
          <KV k="Target margin"><span className="font-mono">{t.margin}%</span></KV>
          <KV k={<span className="font-semibold text-gray-700">Net profit</span>} className="bg-emerald-50 -mx-3 px-3"><span className="font-mono font-bold text-emerald-700">${b.netProfit.toFixed(2)}</span></KV>
        </div>
      </div>
    </MSheet>
  )
}

function MarginDetailSheet({ d, onClose }: { d: MarginDetail; onClose: () => void }) {
  const b = breakdownAtPrice(d.price, d.avgUnitCost, d.avgCostCode, d.fees)
  const marginColor = b.marginPct < 0 ? 'text-red-600' : b.marginPct < 10 ? 'text-amber-600' : 'text-emerald-700'
  const profitColor = b.netProfit < 0 ? 'text-red-600' : 'text-emerald-700'
  return (
    <MSheet title="Margin at current price" subtitle={`${d.row.sellerSku} · on ${mpName(d.row.marketplace === 'backmarket' ? 'backmarket' : 'amazon')}`} onClose={onClose} z={60}
      footer={<Btn className="w-full" onClick={onClose}>Close</Btn>}>
      <div className="p-4 space-y-3">
        {d.templateName && <p className="text-[13px] text-gray-500">Template: <span className="text-gray-700">{d.templateName}</span> · {d.readyForSale} in stock</p>}
        <div className="rounded-xl border border-gray-200 divide-y divide-gray-100 px-3">
          <KV k={<span className="font-semibold text-gray-700">Selling price</span>}><span className="font-mono font-semibold">${b.price.toFixed(2)}</span></KV>
          <KV k="− Avg unit cost (in stock)"><span className="font-mono text-red-600">−${b.avgUnitCost.toFixed(2)}</span></KV>
          <KV k="− Cost code"><span className="font-mono text-red-600">−${b.avgCostCode.toFixed(2)}</span></KV>
          <KV k={`− Commission (${b.commissionPct}%)`}><span className="font-mono text-red-600">−${b.commission.toFixed(2)}</span></KV>
          <KV k="− Shipping (preset)"><span className="font-mono text-red-600">−${b.shipping.toFixed(2)}</span></KV>
          <KV k={<span className="font-semibold text-gray-700">Net profit</span>} className={clsx('-mx-3 px-3', b.netProfit < 0 ? 'bg-red-50' : 'bg-emerald-50')}><span className={clsx('font-mono font-bold', profitColor)}>${b.netProfit.toFixed(2)}</span></KV>
          <KV k={<span className="font-semibold text-gray-700">Net margin</span>}><span className={clsx('font-mono font-bold', marginColor)}>{b.marginPct.toFixed(1)}%</span></KV>
        </div>
      </div>
    </MSheet>
  )
}
