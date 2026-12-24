'use client'
/**
 * Phone UI for View Stock. ALL state, filtering, sorting, totals, export and
 * copy logic come from `useInventoryView()` — the same hook the desktop
 * /inventory grid uses — and every tool sheet is driven by the same per-modal
 * hooks as the desktop modals (see ./InventorySheets). Presentation only here.
 *
 * Deep links: ?search=<text> pre-fills search (same as desktop) and
 * ?open=add|move|convert|regrade|sn-lookup auto-opens a tool, mirroring the
 * desktop /inventory/add, /move, /convert, /sn-lookup sub-routes.
 */
import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { clsx } from 'clsx'
import {
  Plus, ArrowRightLeft, Tag, Search, Download, Copy, Check, Clock, SlidersHorizontal, ArrowUpDown,
  Barcode, Package, Loader2, MapPin, ChevronRight, ChevronUp, ChevronDown,
} from 'lucide-react'
import GradeBadge from '@/components/GradeBadge'
import SNLookupModal from '@/components/SNLookupModal'
import {
  useInventoryView, marketplacePresence, MP_FACETS, type InventoryItem, type OpenModal, type SortKey,
} from '@/components/InventoryView'
import {
  MobileHeader, HeaderButton, HeaderSearch, MSheet, Btn, Chip, Field, ErrorNote, PhoneModalFrame, TapCheck, selectCls,
} from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'
import { SerialsSheet, MpSalesSheet, ConvertSheet, MoveSheet, RegradeSheet, AddRemoveSheet } from './InventorySheets'

type H = ReturnType<typeof useInventoryView>

const OPEN_KEYS: OpenModal[] = ['add', 'sn-lookup', 'move', 'convert', 'regrade']

// Sort keys that have a header button on the desktop grid.
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'sku', label: 'SKU' },
  { key: 'grade', label: 'Grade' },
  { key: 'location', label: 'Location' },
  { key: 'warehouse', label: 'Warehouse' },
  { key: 'onHand', label: 'On hand' },
  { key: 'reserved', label: 'Reserved' },
  { key: 'available', label: 'Available' },
  { key: 'mpSales', label: 'MP sales (recent)' },
  { key: 'marketplace', label: 'Marketplace count' },
  { key: 'value', label: 'Value' },
  { key: 'avgCost', label: 'Avg cost' },
]

const usd0 = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const usd2 = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export default function MobileInventory() {
  const router = useRouter()
  const sp = useSearchParams()
  const openParam = sp.get('open') as OpenModal | null
  const openModal = openParam && OPEN_KEYS.includes(openParam) ? openParam : undefined
  const h = useInventoryView({ openModal })
  const [showFilters, setShowFilters] = useState(false)
  const [showSort, setShowSort] = useState(false)
  useRegisterMobileRefresh(h.load)

  // Closing a tool that was deep-linked clears ?open= (desktop does router.replace('/inventory')).
  const closeTool = (which: OpenModal, hide: () => void) => () => {
    hide()
    if (openModal === which) router.replace('/m/inventory')
  }

  const filterCount = (h.warehouseId ? 1 : 0) + (h.locationId ? 1 : 0) + (h.gradeId ? 1 : 0) + h.mpFilter.size
  const sortLabel = h.sortKey ? SORTS.find(s => s.key === h.sortKey)?.label ?? h.sortKey : null

  const tool = 'min-w-0 flex flex-col items-center justify-center gap-1 px-1 min-h-[64px] py-2 rounded-2xl border text-[11px] font-semibold leading-tight text-center active:scale-[0.97] transition disabled:opacity-50'

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+24px)]">
      <MobileHeader
        title="View Stock"
        right={<HeaderButton label="Export current view to Excel" onClick={h.exportXlsx} disabled={h.sortedItems.length === 0}><Download size={21} /></HeaderButton>}
      >
        <HeaderSearch value={h.search} onChange={h.setSearch} placeholder="Search product or SKU…" />
      </MobileHeader>

      {/* Tools */}
      <div className="bg-white border-b border-gray-200">
        {/* 4-column grid (2 rows) so all 7 tools are visible without horizontal scrolling. */}
        <div className="grid grid-cols-4 gap-2 px-3 py-3">
          <button type="button" className={clsx(tool, 'bg-amazon-blue border-amazon-blue text-white')} onClick={() => h.setShowInventory(true)}>
            <Plus size={20} />Add / Remove
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={() => h.setShowMove(true)}>
            <ArrowRightLeft size={20} className="text-gray-500" />Move
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={() => h.setShowConvert(true)}>
            <Tag size={20} className="text-gray-500" />Convert SKU
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={() => h.setShowRegrade(true)}>
            <Tag size={20} className="text-indigo-500" />Regrade
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={() => h.setShowLookup(true)}>
            <Search size={20} className="text-gray-500" />SN Lookup
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={h.copyFilteredSkus} disabled={h.sortedItems.length === 0}>
            {h.skusCopied ? <Check size={20} className="text-emerald-600" /> : <Copy size={20} className="text-gray-500" />}
            {h.skusCopied ? 'Copied!' : 'Copy SKUs'}
          </button>
          <button type="button" className={clsx(tool, 'bg-white border-gray-200 text-gray-700')} onClick={h.exportXlsx} disabled={h.sortedItems.length === 0}>
            <Download size={20} className="text-gray-500" />Export
          </button>
        </div>
        {/* Filter chips */}
        <div className="flex flex-wrap gap-2 px-3 pb-3">
          <Chip active={filterCount > 0} onClick={() => setShowFilters(true)}><SlidersHorizontal size={14} /> Filters{filterCount ? ` · ${filterCount}` : ''}</Chip>
          <Chip active={h.agedFg} onClick={h.toggleAgedFg} className={h.agedFg ? '!bg-amber-500 !border-amber-500' : ''}><Clock size={14} /> Aged {'>'}30d</Chip>
          <Chip active={!!h.sortKey} onClick={() => setShowSort(true)}>
            <ArrowUpDown size={14} /> {sortLabel ? <>{sortLabel} {h.sortDir === 'asc' ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</> : 'Sort'}
          </Chip>
          {h.mpFilter.size > 0 && Array.from(h.mpFilter).map(f => (
            <Chip key={f} active onClick={() => h.toggleMpFacet(f)} className="!bg-amazon-blue/10 !text-amazon-blue">{MP_FACETS.find(x => x.key === f)?.label} ✕</Chip>
          ))}
        </div>
      </div>

      <div className="px-3 pt-3 space-y-2.5">
        {h.items.length > 0 && (
          <div className="rounded-2xl bg-white border border-gray-200 shadow-sm px-3 py-2.5">
            <div className="grid grid-cols-4 gap-1 text-center">
              <Stat label="SKUs" value={h.visibleItems.length.toLocaleString()} />
              <Stat label="On hand" value={h.totalOnHand.toLocaleString()} />
              <Stat label="Reserved" value={h.totalReserved.toLocaleString()} tone={h.totalReserved > 0 ? 'text-amber-600' : undefined} />
              <Stat label="Available" value={h.totalAvailable.toLocaleString()} />
            </div>
            {h.totalValue > 0 && (
              <p className="mt-2 pt-2 border-t border-gray-100 text-center text-[13px] text-gray-500">
                Total value <span className="font-bold text-emerald-700">{usd0(h.totalValue)}</span>
              </p>
            )}
          </div>
        )}

        {h.err && <ErrorNote msg={h.err} onClose={() => h.setErr('')} />}

        {h.loading ? (
          <div className="py-20 text-center text-sm text-gray-400"><Loader2 size={22} className="mx-auto animate-spin mb-2" />Loading…</div>
        ) : h.items.length === 0 ? (
          <div className="py-16 text-center">
            <Package size={36} className="mx-auto text-gray-300 mb-3" />
            <p className="text-sm font-medium text-gray-500">No inventory found</p>
            {(h.warehouseId || h.locationId || h.search) && (
              <Btn className="mt-4" onClick={() => { h.setWarehouseId(''); h.setLocationId(''); h.setSearch('') }}>Clear filters</Btn>
            )}
          </div>
        ) : h.sortedItems.length === 0 ? (
          <p className="py-10 text-center text-sm text-gray-400">No SKUs match the selected marketplace filter.</p>
        ) : (
          h.sortedItems.map(item => <ItemCard key={item.id} h={h} item={item} />)
        )}
      </div>

      {showFilters && <FiltersSheet h={h} onClose={() => setShowFilters(false)} />}
      {showSort && <SortSheet h={h} onClose={() => setShowSort(false)} />}

      {h.serialTarget && (
        <SerialsSheet product={h.serialTarget.product} location={h.serialTarget.location} gradeId={h.serialTarget.gradeId} onClose={() => h.setSerialTarget(null)} />
      )}
      {h.mpTarget && (
        <MpSalesSheet product={h.mpTarget.product} gradeId={h.mpTarget.gradeId} gradeLabel={h.mpTarget.gradeLabel} onClose={() => h.setMpTarget(null)} />
      )}
      {h.showConvert && <ConvertSheet onClose={closeTool('convert', () => h.setShowConvert(false))} />}
      {h.showMove && <MoveSheet onClose={closeTool('move', () => h.setShowMove(false))} />}
      {h.showRegrade && <RegradeSheet warehouses={h.warehouses} onClose={closeTool('regrade', () => h.setShowRegrade(false))} />}
      {h.showLookup && (
        <PhoneModalFrame>
          <SNLookupModal onClose={closeTool('sn-lookup', () => h.setShowLookup(false))} />
        </PhoneModalFrame>
      )}
      {h.showInventory && (
        <AddRemoveSheet warehouses={h.warehouses} onClose={closeTool('add', () => h.setShowInventory(false))} onDone={() => h.load()} />
      )}
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{label}</p>
      <p className={clsx('text-[15px] font-bold tabular-nums text-gray-900', tone)}>{value}</p>
    </div>
  )
}

// ─── Item card ───────────────────────────────────────────────────────────────

function ItemCard({ h, item }: { h: H; item: InventoryItem }) {
  const value = item.unitCost != null ? item.onHand * item.unitCost : null
  const p = marketplacePresence(item)
  const fg = item.location.isFinishedGoods
  const mp = item.mpSalesRecent ?? 0
  const redImg = { filter: 'grayscale(1) sepia(1) saturate(8) hue-rotate(-40deg) brightness(0.85)' }
  return (
    <div className="rounded-2xl bg-white border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-3 pt-3 pb-2">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-[14px] font-bold text-gray-900 break-all">{item.product.sku}</span>
              {item.grade && <GradeBadge grade={item.grade.grade} size="sm" />}
            </div>
            <p className="text-[12px] text-gray-500 line-clamp-2 mt-0.5">{item.product.description}</p>
          </div>
          {/* Marketplace presence (same rules as the desktop "Market" column) */}
          <div className="shrink-0 flex items-center gap-1 pt-0.5">
            {!p.hasMfn && !p.hasFba && !p.hasBm ? (
              <span className="text-[11px] text-gray-300">No MP</span>
            ) : (
              <>
                {p.hasMfn && (
                  <span title={p.amazonSuspended ? 'Amazon MFN — suspended' : 'Amazon MFN'}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/logos/amazon-icon.png" alt="Amazon MFN" width={22} height={22} className="rounded" style={p.amazonSuspended ? redImg : undefined} />
                  </span>
                )}
                {p.hasFba && (
                  <span title={p.amazonSuspended ? 'Amazon FBA — suspended' : 'Amazon FBA'} className={clsx('inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5', p.amazonSuspended ? 'bg-red-100' : 'bg-blue-100')}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/logos/amazon-icon.png" alt="FBA" width={14} height={14} className="rounded" style={p.amazonSuspended ? redImg : undefined} />
                    <span className={clsx('text-[10px] font-bold', p.amazonSuspended ? 'text-red-700' : 'text-blue-700')}>FBA</span>
                  </span>
                )}
                {p.hasBm && (
                  <span title={p.bmSuspended ? 'Back Market — suspended' : 'Back Market'} className={clsx('inline-flex', p.bmSuspended ? 'text-red-600' : 'text-gray-900')}>
                    <svg xmlns="http://www.w3.org/2000/svg" width={18} height={18} viewBox="0 0.72 182 166.32" aria-label="Back Market">
                      <path d="M167.45.72H14.55C6.51.72 0 7.21 0 15.23v136.58c0 8.02 6.51 14.51 14.55 14.51h152.9c8.03 0 14.55-6.5 14.55-14.51V15.23C182 7.22 175.49.72 167.45.72ZM99.14 133.69H69.13c-.96 0-1.87-.38-2.55-1.06L18.54 84.59c-.59-.59-.59-1.55 0-2.15L66.58 34.4c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56L52.25 82.44c-.59.59-.59 1.55 0 2.15l47.54 47.54c.58.58.17 1.56-.65 1.56Zm16.04-49.1 47.54 47.54c.58.58.17 1.56-.65 1.56h-30.01c-.96 0-1.87-.38-2.55-1.06L81.47 84.58c-.59-.59-.59-1.55 0-2.15l48.04-48.04c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56l-47.54 47.54c-.59.59-.59 1.55 0 2.15Z" fill="currentColor" />
                    </svg>
                  </span>
                )}
              </>
            )}
          </div>
        </div>
        <p className="flex items-center gap-1.5 mt-1.5 text-[12px] text-gray-600">
          <MapPin size={13} className="text-gray-400 shrink-0" />
          <span className="font-semibold">{item.location.name}</span>
          <span className="text-gray-400">· {item.location.warehouse.name}</span>
          {item.product.isSerializable
            ? <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-purple-600"><Barcode size={14} /> Serialized</span>
            : <span className="ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium bg-gray-100 text-gray-500">Non-serial</span>}
        </p>
      </div>

      <div className="grid grid-cols-4 border-t border-gray-100 divide-x divide-gray-100 text-center">
        <div className="py-1.5">
          <p className="text-[10px] font-semibold uppercase text-gray-400">On hand</p>
          {item.product.isSerializable ? (
            <button type="button" onClick={() => h.setSerialTarget({ product: item.product, location: item.location, gradeId: item.grade?.id ?? null })}
              className="inline-flex items-center justify-center gap-0.5 h-9 px-2 rounded-lg text-[16px] font-bold text-amazon-blue tabular-nums active:bg-blue-50" aria-label="View serial numbers">
              {item.onHand}<ChevronRight size={14} />
            </button>
          ) : <p className="h-9 leading-9 text-[16px] font-bold text-gray-900 tabular-nums">{item.onHand}</p>}
        </div>
        <div className="py-1.5">
          <p className="text-[10px] font-semibold uppercase text-gray-400">Reserved</p>
          <p className={clsx('h-9 leading-9 text-[16px] tabular-nums', item.reserved > 0 ? 'font-semibold text-amber-600' : 'text-gray-300')}>{item.reserved > 0 ? item.reserved : '—'}</p>
        </div>
        <div className="py-1.5">
          <p className="text-[10px] font-semibold uppercase text-gray-400">Available</p>
          <p className="h-9 leading-9 text-[16px] font-bold text-gray-900 tabular-nums">{item.onHand - item.reserved}</p>
        </div>
        <div className="py-1.5">
          <p className="text-[10px] font-semibold uppercase text-gray-400">MP sales</p>
          {fg ? (
            mp > 0 ? (
              <button type="button" onClick={() => h.openMpNow(item)} className="inline-flex items-center justify-center gap-0.5 h-9 px-2 rounded-lg text-[16px] font-bold text-amazon-blue tabular-nums active:bg-blue-50" aria-label="Marketplace sales detail">
                {mp}<ChevronRight size={14} />
              </button>
            ) : <p className="h-9 leading-9 text-[16px] text-gray-300">0</p>
          ) : <p className="h-9 leading-9 text-[16px] text-gray-300" title="Shown for finished-goods locations">—</p>}
        </div>
      </div>

      <div className="flex items-center justify-between border-t border-gray-100 px-3 py-2 text-[13px]">
        <span className="text-gray-500">Value</span>
        <span className="tabular-nums">
          {value != null ? <span className="font-bold text-gray-900">{usd2(value)}</span> : <span className="text-gray-300">—</span>}
          {item.unitCost != null && <span className="text-[12px] text-gray-400"> @ {usd2(item.unitCost)}</span>}
        </span>
      </div>
    </div>
  )
}

// ─── Filter / sort sheets ────────────────────────────────────────────────────

function FiltersSheet({ h, onClose }: { h: H; onClose: () => void }) {
  return (
    <MSheet title="Filters" onClose={onClose}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={() => { h.setWarehouseId(''); h.setLocationId(''); h.setGradeId(''); h.setMpFilter(new Set()) }}>Reset</Btn>
        <Btn tone="primary" className="flex-1" onClick={onClose}>Done</Btn>
      </div>}>
      <div className="p-4 space-y-4">
        <Field label="Warehouse">
          <select value={h.warehouseId} onChange={e => h.setWarehouseId(e.target.value)} className={selectCls}>
            <option value="">All warehouses</option>
            {h.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
        <Field label="Location">
          <select value={h.locationId} onChange={e => h.setLocationId(e.target.value)} disabled={!h.warehouseId} className={selectCls}>
            <option value="">All locations</option>
            {h.filteredLocations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
        {h.allGrades.length > 0 && (
          <Field label="Grade">
            <select value={h.gradeId} onChange={e => h.setGradeId(e.target.value)} className={selectCls}>
              <option value="">All grades</option>
              {h.allGrades.map(g => <option key={g.id} value={g.id}>{g.grade}</option>)}
              <option value="none">Ungraded</option>
            </select>
          </Field>
        )}
        <div>
          <p className="text-[12px] font-semibold text-gray-600 mb-1">Live on marketplace <span className="font-normal text-gray-400">(any checked)</span></p>
          <div className="rounded-xl border border-gray-200 divide-y divide-gray-100">
            {MP_FACETS.map(f => (
              <div key={f.key} onClick={() => h.toggleMpFacet(f.key)}
                className={clsx('w-full flex items-center gap-3 px-3 min-h-[48px] text-left text-[14px] text-gray-800 active:bg-gray-50 cursor-pointer', f.divider && 'border-t-4 border-t-gray-100')}>
                <TapCheck checked={h.mpFilter.has(f.key)} onChange={() => h.toggleMpFacet(f.key)} label={f.label} />
                {f.label}
              </div>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between rounded-xl border border-gray-200 px-3 min-h-[52px]">
          <div>
            <p className="text-[14px] font-semibold text-gray-800">Aged {'>'}30d (finished goods)</p>
            <p className="text-[11px] text-gray-500">Auto-selects the FG location; restores filters when off</p>
          </div>
          <Btn tone={h.agedFg ? 'primary' : 'secondary'} className="!h-10" onClick={h.toggleAgedFg}>{h.agedFg ? 'On' : 'Off'}</Btn>
        </div>
      </div>
    </MSheet>
  )
}

function SortSheet({ h, onClose }: { h: H; onClose: () => void }) {
  return (
    <MSheet title="Sort" subtitle="Tap again to flip direction" onClose={onClose}
      footer={<div className="flex gap-2">
        <Btn className="flex-1" onClick={() => { h.setSortKey(null); h.setSortDir('asc') }}>Default order</Btn>
        <Btn tone="primary" className="flex-1" onClick={onClose}>Done</Btn>
      </div>}>
      <div className="divide-y divide-gray-100">
        {SORTS.map(s => {
          const active = h.sortKey === s.key
          return (
            <button key={s.key} type="button" onClick={() => h.toggleSort(s.key)}
              className={clsx('w-full flex items-center justify-between px-4 min-h-[52px] text-left text-[15px] active:bg-gray-50', active ? 'font-bold text-amazon-blue' : 'text-gray-800')}>
              {s.label}
              {active && <span className="inline-flex items-center gap-1 text-[12px] font-semibold">{h.sortDir === 'asc' ? <><ChevronUp size={16} /> Ascending</> : <><ChevronDown size={16} /> Descending</>}</span>}
            </button>
          )
        })}
      </div>
    </MSheet>
  )
}
