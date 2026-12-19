'use client'
import { createPortal } from 'react-dom'
import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { Plus, Search, Trash2, X, AlertCircle, Tags, RefreshCw, Link2, Unlink, Upload, Package, Check, Loader2, DollarSign, Eraser, Ban, Download } from 'lucide-react'
import { clsx } from 'clsx'
import { resolveFees, computeTargetPrice, breakdownAtPrice, marginAtPrice, type CalcTemplate, type TemplateFees } from '@/lib/target-margin'
import CalculationTemplateManager from './CalculationTemplateManager'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface MskuProduct {
  id: string
  sku: string
  description: string
  defaultPackagePresetId: string | null
}

export interface MskuGrade {
  id: string
  grade: string
}

export interface MarketplaceSku {
  id: string
  productId: string
  product: MskuProduct
  gradeId: string | null
  grade: MskuGrade | null
  marketplace: string
  accountId: string | null
  sellerSku: string
  asin: string | null
  fnsku: string | null
  syncQty: boolean
  suspended: boolean
  maxQty: number | null
  isDefaultSku: boolean
  seeSaw: boolean
  seeSawActive: boolean
  simulList: boolean
  targetMarginPct: string | null
  calculationTemplateId: string | null
  fulfillmentChannel: string | null
  itemCondition: string | null
  bmListingId: string | null
  createdAt: string
  price: string | null
  minPrice: string | null
  maxPrice: string | null
  listingStatus: string | null
  shippingTemplate: string | null
  buyBoxPrice: string | null
  buyBoxSeller: string | null
  buyBoxIsPrime: boolean | null
  buyBoxFulfillment: string | null
  backboxWon: boolean | null
  backboxPrice: string | null
  backboxPriceToWin: string | null
  // FBA inventory from Amazon (null unless FBA)
  fbaAvailableQty: number | null
  fbaReservedQty: number | null
  fbaTransferQty: number | null
  fbaInboundQty: number | null
}

export interface MarketplaceListing {
  id: string
  marketplace: string
  sellerSku: string
  title: string | null
  accountId: string | null
  fulfillmentChannel: string | null
  lastSyncedAt: string
  mskuId: string | null
  msku: {
    id: string
    product: MskuProduct
    grade: MskuGrade | null
  } | null
}

export interface ProductSearchResult {
  id: string
  sku: string
  description: string
}

export interface GradeOption {
  id: string
  grade: string
}

export interface QtyBreakdown {
  mskuId: string
  onHand: number
  readyForSale: number
  avgUnitCost: number | null
  avgCostCode: number | null
  reserved: number
  pendingOrders: number
  pendingPayment: number
  inbound: number
  inboundPendingDeduct: number
  inboundAmazonPendingDeduct: number
  available: number
  maxQty: number | null
  pushing: number
  lowStockBuffer: boolean
  groupSize: number
  splitPct: number
  isDefaultSku: boolean
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export async function apiFetch(url: string) {
  const res = await fetch(url)
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

export async function apiPost(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let data: any
  try { data = JSON.parse(text) } catch { throw new Error(text || `Request failed (${res.status})`) }
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

export async function apiPatch(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

async function apiDelete(url: string) {
  const res = await fetch(url, { method: 'DELETE' })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

// ─── Constants ────────────────────────────────────────────────────────────────

export const TABS = [
  { key: 'all',         label: 'All' },
  { key: 'amazon',      label: 'Amazon' },
  { key: 'backmarket',  label: 'Back Market' },
  { key: 'wholesale',   label: 'Wholesale' },
] as const

export type TabKey = typeof TABS[number]['key']

export type ViewMode = 'mapped' | 'synced'

// ─── Error Banner ─────────────────────────────────────────────────────────────

function ErrorBanner({ msg, onClose }: { msg: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
      <AlertCircle size={14} className="shrink-0" />
      <span className="flex-1">{msg}</span>
      <button type="button" onClick={onClose} className="shrink-0 hover:text-red-900">
        <X size={14} />
      </button>
    </div>
  )
}

// ─── Success Toast ────────────────────────────────────────────────────────────

function SuccessToast({ msg, onClose }: { msg: string; onClose: () => void }) {
  useEffect(() => {
    const t = setTimeout(onClose, 4000)
    return () => clearTimeout(t)
  }, [onClose])

  return (
    <div className="flex items-center gap-2 rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
      <span className="flex-1">{msg}</span>
      <button type="button" onClick={onClose} className="shrink-0 hover:text-green-900">
        <X size={14} />
      </button>
    </div>
  )
}

// ─── Product Search Input ─────────────────────────────────────────────────────

function ProductSearchInput({
  selected,
  onSelect,
  onClear,
}: {
  selected: ProductSearchResult | null
  onSelect: (p: ProductSearchResult) => void
  onClear: () => void
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ProductSearchResult[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [dropPos, setDropPos] = useState({ top: 0, left: 0, width: 0 })

  function updateDropPos() {
    if (inputRef.current) {
      const r = inputRef.current.getBoundingClientRect()
      setDropPos({ top: r.bottom + 4, left: r.left, width: r.width })
    }
  }

  useEffect(() => {
    if (!query.trim()) { setResults([]); return }
    const t = setTimeout(async () => {
      setLoading(true)
      try {
        const data = await apiFetch(`/api/products?search=${encodeURIComponent(query.trim())}`)
        setResults(data.data ?? [])
        setOpen(true)
        updateDropPos()
      } catch {
        setResults([])
      } finally {
        setLoading(false)
      }
    }, 250)
    return () => clearTimeout(t)
  }, [query])

  useEffect(() => {
    function handler(e: MouseEvent) {
      const target = e.target as Node
      if (wrapperRef.current?.contains(target)) return
      if (dropdownRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  if (selected) {
    return (
      <div className="flex items-center gap-2 h-8 rounded border-2 border-green-400 bg-green-50 px-2 text-xs ring-1 ring-green-200">
        <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-green-500 text-white shrink-0">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
        </span>
        <span className="font-mono font-semibold text-green-800">{selected.sku}</span>
        <span className="text-green-600 truncate flex-1">{selected.description}</span>
        <button type="button" onClick={() => { onClear(); setQuery('') }} className="text-green-400 hover:text-red-500 transition-colors">
          <X size={12} />
        </button>
      </div>
    )
  }

  const dropdown = open && results.length > 0 && createPortal(
    <div
      ref={dropdownRef}
      style={{ position: 'fixed', top: dropPos.top, left: dropPos.left, minWidth: Math.max(dropPos.width, 360), zIndex: 9999 }}
      className="bg-white border border-gray-200 rounded-lg shadow-lg max-h-64 overflow-y-auto"
    >
      {results.map(p => (
        <button
          key={p.id}
          type="button"
          onClick={() => { onSelect(p); setQuery(''); setOpen(false) }}
          className="w-full flex items-center gap-2 px-3 py-2.5 text-xs text-left hover:bg-gray-50"
        >
          <span className="font-mono text-gray-700 shrink-0">{p.sku}</span>
          <span className="text-gray-500 truncate">{p.description}</span>
        </button>
      ))}
    </div>,
    document.body,
  )

  const emptyMsg = open && query.trim() && results.length === 0 && !loading && createPortal(
    <div
      style={{ position: 'fixed', top: dropPos.top, left: dropPos.left, width: dropPos.width, zIndex: 9999 }}
      className="bg-white border border-gray-200 rounded-lg shadow-lg px-3 py-2 text-xs text-gray-400"
    >
      No products found
    </div>,
    document.body,
  )

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative">
        <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          onFocus={() => { if (results.length > 0) { updateDropPos(); setOpen(true) } }}
          placeholder="Search products…"
          className="w-full h-8 rounded border border-gray-300 pl-7 pr-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue"
        />
        {loading && (
          <span className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 border border-gray-300 border-t-amazon-blue rounded-full animate-spin" />
        )}
      </div>
      {dropdown}
      {emptyMsg}
    </div>
  )
}

// ─── Qty Badge with Portal Tooltip ───────────────────────────────────────────

function QtyBadge({ breakdown }: { breakdown: QtyBreakdown }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [hover, setHover] = useState(false)
  const [pos, setPos] = useState({ top: 0, left: 0 })

  function handleEnter() {
    if (ref.current) {
      const r = ref.current.getBoundingClientRect()
      setPos({ top: r.bottom + 8, left: r.left + r.width / 2 })
    }
    setHover(true)
  }

  return (
    <>
      <span
        ref={ref}
        onMouseEnter={handleEnter}
        onMouseLeave={() => setHover(false)}
        className="inline-flex items-center justify-center font-mono text-xs font-semibold text-blue-700 bg-blue-50 rounded px-2 py-0.5 cursor-default"
      >
        {breakdown.pushing}
      </span>
      {hover && createPortal(
        <div
          style={{ top: pos.top, left: pos.left, transform: 'translateX(-50%)' }}
          className="fixed z-[9999]"
        >
          <div className="w-2 h-2 bg-gray-900 rotate-45 mx-auto -mb-1" />
          <div className="bg-gray-900 text-white text-[11px] rounded-lg px-3 py-2 whitespace-nowrap shadow-lg">
            <div className="font-semibold mb-1">Qty Breakdown</div>
            <div className="flex justify-between gap-4">
              <span className="text-gray-300">On Hand</span>
              <span className="font-mono">{breakdown.onHand}</span>
            </div>
            {breakdown.reserved > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300">Reserved</span>
                <span className="font-mono text-yellow-300">-{breakdown.reserved}</span>
              </div>
            )}
            {breakdown.pendingOrders > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300">Pending Orders (Amazon)</span>
                <span className="font-mono text-red-300">-{breakdown.pendingOrders}</span>
              </div>
            )}
            {breakdown.pendingPayment > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300">Pending Payment (Amazon)</span>
                <span className="font-mono text-amber-300">-{breakdown.pendingPayment}</span>
              </div>
            )}
            {breakdown.inbound > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300" title="Presell units from 'Almost Here' purchase orders (per-PO % applied)">Presell Qty (inbound)</span>
                <span className="font-mono text-sky-300">+{breakdown.inbound}</span>
              </div>
            )}
            {breakdown.inboundPendingDeduct > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300" title="Every Pending fulfillment-grid order, deducted in full from the presell qty">Pending vs presell</span>
                <span className="font-mono text-amber-300">-{breakdown.inboundPendingDeduct}</span>
              </div>
            )}
            {breakdown.inboundAmazonPendingDeduct > 0 && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300" title="Amazon MFN pending, the same qty subtracted from on-hand, also deducted from the presell qty">Amazon Pending vs presell</span>
                <span className="font-mono text-amber-300">-{breakdown.inboundAmazonPendingDeduct}</span>
              </div>
            )}
            <div className="flex justify-between gap-4 border-t border-gray-700 mt-1 pt-1">
              <span className="text-gray-300">Available</span>
              <span className="font-mono font-bold">{breakdown.available}</span>
            </div>
            {breakdown.maxQty != null && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300">Max Cap</span>
                <span className="font-mono text-orange-300">{breakdown.maxQty}</span>
              </div>
            )}
            {breakdown.groupSize > 1 && (
              <div className="flex justify-between gap-4 border-t border-gray-700 mt-1 pt-1">
                <span className="text-gray-300">Split</span>
                <span className="font-mono text-purple-300">{breakdown.splitPct}% ({breakdown.groupSize} SKUs)</span>
              </div>
            )}
            {breakdown.lowStockBuffer && (
              <div className="flex justify-between gap-4">
                <span className="text-gray-300">Low Stock Buffer</span>
                <span className="font-mono text-orange-300">{breakdown.isDefaultSku || breakdown.groupSize <= 1 ? 'cap 1' : '→ default SKU'}</span>
              </div>
            )}
            {(breakdown.pushing !== breakdown.available || breakdown.groupSize > 1) && (
              <div className="flex justify-between gap-4 border-t border-gray-700 mt-1 pt-1">
                <span className="text-gray-300">Pushing</span>
                <span className="font-mono font-bold text-green-300">{breakdown.pushing}</span>
              </div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

// ─── Fulfillment Badge ───────────────────────────────────────────────────────

function FulfillmentBadge({ channel }: { channel: string | null }) {
  if (!channel) return null
  const isFBA = channel === 'FBA'
  return (
    <span className={clsx(
      'inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold',
      isFBA ? 'bg-purple-100 text-purple-700' : 'bg-gray-200 text-gray-600',
    )}>
      {isFBA ? 'FBA' : 'MFN'}
    </span>
  )
}

// ─── Inline Mapping Row ──────────────────────────────────────────────────────

function InlineMappingRow({
  listing,
  onMapped,
  onError,
}: {
  listing: MarketplaceListing
  onMapped: () => void
  onError: (msg: string) => void
}) {
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(null)
  const [grades, setGrades] = useState<GradeOption[]>([])
  const [gradeId, setGradeId] = useState('')
  const [mapping, setMapping] = useState(false)

  // Load global grades on mount
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const data = await apiFetch('/api/grades')
        if (!cancelled) {
          setGrades((data.data ?? []).map((g: { id: string; grade: string }) => ({ id: g.id, grade: g.grade })))
        }
      } catch {
        if (!cancelled) setGrades([])
      }
    })()
    return () => { cancelled = true }
  }, [])

  async function handleMap() {
    if (!selectedProduct) { onError('Select a product first'); return }
    setMapping(true)
    try {
      await apiPost('/api/marketplace-skus/map', {
        listingId: listing.id,
        productId: selectedProduct.id,
        gradeId: gradeId || null,
      })
      onMapped()
    } catch (e: unknown) {
      onError(e instanceof Error ? e.message : 'Mapping failed')
    } finally {
      setMapping(false)
    }
  }

  return (
    <tr className="hover:bg-gray-50 bg-amber-50/30">
      <td className="px-3 py-2 font-mono text-xs font-medium text-gray-900">{listing.sellerSku}</td>
      <td className="px-3 py-2">
        <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-700">
          Unmapped
        </span>
      </td>
      <td className="px-3 py-2 text-xs text-gray-500 max-w-[200px] truncate" title={listing.title ?? ''}>
        {listing.title ?? '—'}
      </td>
      <td className="px-3 py-2">
        <span className={clsx(
          'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize',
          listing.marketplace === 'amazon' && 'bg-orange-100 text-orange-700',
          listing.marketplace === 'backmarket' && 'bg-green-100 text-green-700',
        )}>
          {listing.marketplace === 'backmarket' ? 'Back Market' : listing.marketplace}
        </span>
      </td>
      <td className="px-3 py-2">
        <FulfillmentBadge channel={listing.fulfillmentChannel} />
      </td>
      <td className="px-3 py-2 font-mono text-xs text-gray-500">{listing.accountId ?? '—'}</td>
      {/* Inline mapping controls */}
      <td className="px-4 py-2" colSpan={2}>
        <div className="flex items-center gap-2">
          <div className="w-48">
            <ProductSearchInput
              selected={selectedProduct}
              onSelect={setSelectedProduct}
              onClear={() => setSelectedProduct(null)}
            />
          </div>
          <select
            value={gradeId}
            onChange={e => setGradeId(e.target.value)}
            disabled={!selectedProduct || grades.length === 0}
            className="h-8 w-28 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:bg-gray-100 disabled:text-gray-400"
          >
            <option value="">No grade</option>
            {grades.map(g => (
              <option key={g.id} value={g.id}>{g.grade}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleMap}
            disabled={mapping || !selectedProduct}
            className="flex items-center gap-1 h-8 px-3 rounded bg-amazon-blue text-white text-xs font-medium hover:bg-amazon-blue/90 disabled:opacity-50 shrink-0"
          >
            <Link2 size={12} />
            {mapping ? 'Mapping…' : 'Map'}
          </button>
        </div>
      </td>
    </tr>
  )
}

// ─── Target Margin ────────────────────────────────────────────────────────────

export interface MarginTarget {
  row: MarketplaceSku
  avgUnitCost: number
  avgCostCode: number
  fees: TemplateFees
  margin: number
  target: number
}

/** Target-margin derivation for a row (shared by the desktop cell and the mobile card). */
export function targetMarginState(row: MarketplaceSku, template: CalcTemplate | null, breakdown: QtyBreakdown | undefined) {
  const margin = row.targetMarginPct != null ? parseFloat(row.targetMarginPct) : null
  const fees = resolveFees(template, row.product.defaultPackagePresetId)
  const avgUnitCost = breakdown?.avgUnitCost ?? null
  const avgCostCode = breakdown?.avgCostCode ?? 0
  // Target margin only applies to items with stock in a Ready-for-Sale (finished-goods) location.
  const inStock = (breakdown?.readyForSale ?? 0) > 0
  const target = margin != null && fees && avgUnitCost != null && inStock
    ? computeTargetPrice(avgUnitCost, avgCostCode, fees, margin)
    : null
  return { margin, fees, avgUnitCost, avgCostCode, inStock, target }
}

/** Avg landed cost (unit + cost code) shown in the Margin column; null when no ready-for-sale stock. */
export function avgLandedCost(b: QtyBreakdown | undefined): { cost: number; unit: number; code: number } | null {
  if (!b || b.avgUnitCost == null || (b.readyForSale ?? 0) <= 0) return null
  return { cost: b.avgUnitCost + (b.avgCostCode ?? 0), unit: b.avgUnitCost, code: b.avgCostCode ?? 0 }
}

/** Net margin at the current price + the breakdown-modal payload (mirrors the desktop "@Price" cell). */
export function marginAtCurrentPrice(s: MarketplaceSku, b: QtyBreakdown | undefined, template: CalcTemplate | null): { m: number; detail: MarginDetail } | null {
  const fees = resolveFees(template, s.product.defaultPackagePresetId)
  const price = s.price != null ? parseFloat(s.price) : null
  if (!fees || !b || b.avgUnitCost == null || price == null || (b.readyForSale ?? 0) <= 0) return null
  const m = marginAtPrice(price, b.avgUnitCost, b.avgCostCode ?? 0, fees)
  if (m == null) return null
  return { m, detail: { row: s, price, avgUnitCost: b.avgUnitCost, avgCostCode: b.avgCostCode ?? 0, fees, readyForSale: b.readyForSale ?? 0, templateName: template?.name ?? null } }
}

/** Per-row target-margin control: a % input plus the computed target price (click to apply). */
function TargetMarginCell({ row, template, breakdown, onSetMargin, onApply }: {
  row: MarketplaceSku
  template: CalcTemplate | null
  breakdown: QtyBreakdown | undefined
  onSetMargin: (id: string, val: number | null) => void
  onApply: (t: MarginTarget) => void
}) {
  const { margin, fees, avgUnitCost, avgCostCode, inStock, target } = targetMarginState(row, template, breakdown)
  return (
    <div className="inline-flex flex-col items-center gap-1">
      <div className="inline-flex items-center gap-0.5">
        <input
          type="number"
          step="0.5"
          min={0}
          max={95}
          defaultValue={row.targetMarginPct ?? ''}
          key={`${row.id}-${row.targetMarginPct ?? ''}`}
          placeholder="—"
          disabled={!fees || !inStock}
          onBlur={(e) => { const raw = e.target.value.trim(); onSetMargin(row.id, raw === '' ? null : parseFloat(raw)) }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
          title={!fees ? 'Assign a Calculation Template to enable target margin' : !inStock ? 'Requires stock in a Ready-for-Sale location' : 'Target net margin %. Leave blank to disable.'}
          className="w-14 text-center font-mono text-xs rounded border border-gray-300 px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:bg-gray-50 disabled:text-gray-300"
        />
        <span className="text-[10px] text-gray-400">%</span>
      </div>
      {!fees ? (
        <span className="text-[10px] text-gray-300" title="Assign a Calculation Template to enable target margin">no template</span>
      ) : !inStock ? (
        <span className="text-[10px] text-gray-300" title="Requires stock in a Ready-for-Sale location">no stock</span>
      ) : margin != null && (
        avgUnitCost == null ? (
          <span className="text-[10px] text-gray-300" title="No in-stock cost available for this SKU/grade">no cost</span>
        ) : target == null ? (
          <span className="text-[10px] text-red-400" title="Margin too high to reach a valid price">unreachable</span>
        ) : (
          <button
            type="button"
            onClick={() => onApply({ row, avgUnitCost, avgCostCode, fees, margin, target })}
            className="font-mono text-[11px] text-emerald-700 hover:text-emerald-900 hover:underline"
            title={`Target price for ${margin}% margin. Click to review & push.`}
          >
            ${target.toFixed(2)}
          </button>
        )
      )}
    </div>
  )
}

/** Confirm dialog shown before a target-margin price is pushed to the marketplace. */
function TargetMarginConfirmModal({ t, currentPrice, saving, onClose, onConfirm }: {
  t: MarginTarget
  currentPrice: string | null
  saving: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const b = breakdownAtPrice(t.target, t.avgUnitCost, t.avgCostCode, t.fees)
  const mp = t.row.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'
  const cur = currentPrice != null ? `$${parseFloat(currentPrice).toFixed(2)}` : '—'
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b">
          <h3 className="text-sm font-semibold text-gray-900">Apply target-margin price</h3>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100"><X size={18} className="text-gray-500" /></button>
        </div>
        <div className="px-5 py-4 space-y-3 text-sm">
          <div className="font-mono text-xs text-gray-600">{t.row.sellerSku}</div>
          <div className="flex items-center justify-center gap-3 text-base">
            <span className="text-gray-500">{cur}</span>
            <span className="text-gray-400">→</span>
            <span className="font-semibold text-emerald-700">${t.target.toFixed(2)}</span>
            <span className="text-xs text-gray-400">on {mp}</span>
          </div>
          <dl className="rounded-md border border-gray-200 divide-y divide-gray-100 text-xs">
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">Avg unit cost</dt><dd className="font-mono">${b.avgUnitCost.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">Cost code</dt><dd className="font-mono">${b.avgCostCode.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">Commission ({b.commissionPct}%)</dt><dd className="font-mono">${b.commission.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">Shipping (preset)</dt><dd className="font-mono">${b.shipping.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">Target margin</dt><dd className="font-mono">{t.margin}%</dd></div>
            <div className="flex justify-between px-3 py-1.5 bg-emerald-50"><dt className="text-gray-700 font-medium">Net profit</dt><dd className="font-mono font-semibold text-emerald-700">${b.netProfit.toFixed(2)}</dd></div>
          </dl>
        </div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t">
          <button onClick={onClose} disabled={saving} className="px-3 py-1.5 text-xs font-medium rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
          <button onClick={onConfirm} disabled={saving} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50">
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            Confirm &amp; push ${t.target.toFixed(2)}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface MarginDetail {
  row: MarketplaceSku
  price: number
  avgUnitCost: number
  avgCostCode: number
  fees: TemplateFees
  readyForSale: number
  templateName: string | null
}

/** Read-only breakdown of the net margin at a SKU's current selling price. */
function MarginBreakdownModal({ d, onClose }: { d: MarginDetail; onClose: () => void }) {
  const b = breakdownAtPrice(d.price, d.avgUnitCost, d.avgCostCode, d.fees)
  const mp = d.row.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'
  const marginColor = b.marginPct < 0 ? 'text-red-600' : b.marginPct < 10 ? 'text-amber-600' : 'text-emerald-700'
  const profitColor = b.netProfit < 0 ? 'text-red-600' : 'text-emerald-700'
  const profitBg = b.netProfit < 0 ? 'bg-red-50' : 'bg-emerald-50'
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b">
          <h3 className="text-sm font-semibold text-gray-900">Margin at current price</h3>
          <button onClick={onClose} className="p-1 rounded hover:bg-gray-100"><X size={18} className="text-gray-500" /></button>
        </div>
        <div className="px-5 py-4 space-y-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-gray-600">{d.row.sellerSku}</span>
            <span className="text-xs text-gray-400">on {mp}</span>
          </div>
          {d.templateName && <div className="text-xs text-gray-500">Template: <span className="text-gray-700">{d.templateName}</span> · {d.readyForSale} in stock</div>}
          <dl className="rounded-md border border-gray-200 divide-y divide-gray-100 text-xs">
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-700 font-medium">Selling price</dt><dd className="font-mono font-medium">${b.price.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">− Avg unit cost (in stock)</dt><dd className="font-mono text-red-600">−${b.avgUnitCost.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">− Cost code</dt><dd className="font-mono text-red-600">−${b.avgCostCode.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">− Commission ({b.commissionPct}%)</dt><dd className="font-mono text-red-600">−${b.commission.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-1.5"><dt className="text-gray-500">− Shipping (preset)</dt><dd className="font-mono text-red-600">−${b.shipping.toFixed(2)}</dd></div>
            <div className={clsx('flex justify-between px-3 py-2', profitBg)}><dt className="text-gray-700 font-medium">Net profit</dt><dd className={clsx('font-mono font-semibold', profitColor)}>${b.netProfit.toFixed(2)}</dd></div>
            <div className="flex justify-between px-3 py-2"><dt className="text-gray-700 font-medium">Net margin</dt><dd className={clsx('font-mono font-semibold', marginColor)}>{b.marginPct.toFixed(1)}%</dd></div>
          </dl>
        </div>
        <div className="flex justify-end px-5 py-3 border-t">
          <button onClick={onClose} className="px-3 py-1.5 text-xs font-medium rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50">Close</button>
        </div>
      </div>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function useMarketplaceSkuManager() {
  const [skus, setSkus] = useState<MarketplaceSku[]>([])
  const [listings, setListings] = useState<MarketplaceListing[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [toast, setToast] = useState('')
  const [tab, setTab] = useState<TabKey>('all')
  const [fbaOnly, setFbaOnly] = useState(false) // Amazon sub-filter: FBA SKUs only
  const [viewMode, setViewMode] = useState<ViewMode>('mapped')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [filterText, setFilterText] = useState('')
  const [gradeFilter, setGradeFilter] = useState<string>('all') // 'all' | 'none' | grade id
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all') // Amazon listing status
  const [suspendedFilter, setSuspendedFilter] = useState<'all' | 'suspended' | 'notsuspended'>('all')
  const [syncing, setSyncing] = useState<string | null>(null)
  const [pushing, setPushing] = useState(false)
  const [lastPushAt, setLastPushAt] = useState<Date | null>(null)
  const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set())
  const [fetchingFnskuIds, setFetchingFnskuIds] = useState<Set<string>>(new Set())
  const [syncQtySort, setSyncQtySort] = useState<'none' | 'enabled' | 'disabled'>('none')
  const [createdSort, setCreatedSort] = useState<'none' | 'newest' | 'oldest'>('none')
  const [readyForSaleSort, setReadyForSaleSort] = useState<'none' | 'desc' | 'asc'>('none')
  const [parentSkuSort, setParentSkuSort] = useState<'none' | 'asc' | 'desc'>('none')
  const [syncPage, setSyncPage] = useState(1)
  const SYNC_PAGE_SIZE = 100
  const [mainPage, setMainPage] = useState(1)
  const MAIN_PAGE_SIZE = 100
  const [qtyMap, setQtyMap] = useState<Record<string, QtyBreakdown>>({})

  // Pricing (Current Price column): live pull + inline edit
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null)
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null)
  const [priceEditValue, setPriceEditValue] = useState('')
  const [priceError, setPriceError] = useState<string | null>(null)
  const [savingPriceId, setSavingPriceId] = useState<string | null>(null)
  const [refreshingPriceId, setRefreshingPriceId] = useState<string | null>(null)
  const [refreshingAllPrices, setRefreshingAllPrices] = useState(false)
  const [priceProgress, setPriceProgress] = useState<{ done: number; total: number } | null>(null)
  // Bulk refresh of price + buy box for the currently filtered mappings (both marketplaces).
  const [refreshingFiltered, setRefreshingFiltered] = useState(false)
  const [filteredProgress, setFilteredProgress] = useState<{ done: number; total: number } | null>(null)
  const priceInputRef = useRef<HTMLInputElement>(null)

  const accountIdFor = (s: MarketplaceSku): string | null => s.accountId ?? activeAccountId

  // ── Target margin + calculation templates ──
  const [marginConfirm, setMarginConfirm] = useState<MarginTarget | null>(null)
  const [marginDetail, setMarginDetail] = useState<MarginDetail | null>(null)
  const [applyingMargin, setApplyingMargin] = useState(false)
  const [calcTemplates, setCalcTemplates] = useState<CalcTemplate[]>([])
  const [showTemplates, setShowTemplates] = useState(false)
  const templateById = (id: string | null) => (id ? calcTemplates.find(t => t.id === id) ?? null : null)

  const loadCalcTemplates = useCallback(async () => {
    try { const d = await apiFetch('/api/calculation-templates'); setCalcTemplates(d.data ?? []) } catch { /* ignore */ }
  }, [])
  useEffect(() => { loadCalcTemplates() }, [loadCalcTemplates])

  async function handleSetTemplate(id: string, templateId: string | null) {
    try {
      await apiPatch(`/api/marketplace-skus/${id}`, { calculationTemplateId: templateId })
      setSkus(prev => prev.map(x => (x.id === id ? { ...x, calculationTemplateId: templateId } : x)))
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to assign template')
    }
  }

  async function bulkAssignCalcTemplate(ids: string[], templateId: string | null) {
    if (ids.length === 0 || assigningCalc) return
    setAssigningCalc(true)
    setErr('')
    try {
      const results = await Promise.allSettled(
        ids.map(id => apiPatch(`/api/marketplace-skus/${id}`, { calculationTemplateId: templateId })),
      )
      const ok = ids.filter((_, i) => results[i].status === 'fulfilled')
      const okSet = new Set(ok)
      setSkus(prev => prev.map(x => (okSet.has(x.id) ? { ...x, calculationTemplateId: templateId } : x)))
      const failed = ids.length - ok.length
      setToast(`Calculation template ${templateId ? 'assigned to' : 'cleared from'} ${ok.length} SKU${ok.length === 1 ? '' : 's'}${failed ? ` (${failed} failed)` : ''}`)
      setSelectedIds(new Set())
      setBulkCalcTemplate('')
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Bulk template assign failed')
    } finally {
      setAssigningCalc(false)
    }
  }

  // Target margins are page-local scratch values: never persisted, so an unpushed
  // number is abandoned on refresh / navigating away. Pushing the price clears it.
  function handleSetTargetMargin(id: string, val: number | null) {
    setSkus(prev => prev.map(x => (x.id === id ? { ...x, targetMarginPct: val != null ? String(val) : null } : x)))
  }

  const [clearingTargets, setClearingTargets] = useState(false)
  function clearUnpushedTargets() {
    if (!window.confirm('Clear all unpushed target margins?')) return
    setClearingTargets(true)
    const cleared = skus.filter(x => x.targetMarginPct != null).length
    setSkus(prev => prev.map(x => (x.targetMarginPct != null ? { ...x, targetMarginPct: null } : x)))
    setToast(`Cleared ${cleared} target margin${cleared !== 1 ? 's' : ''}`)
    setClearingTargets(false)
  }

  async function applyTargetPrice() {
    const t = marginConfirm
    if (!t) return
    const price = Math.round(t.target * 100) / 100
    setApplyingMargin(true)
    try {
      if (t.row.marketplace === 'backmarket') {
        await apiPost('/api/marketplace-skus/backmarket-price', { sellerSku: t.row.sellerSku, price })
      } else {
        const accountId = accountIdFor(t.row)
        if (!accountId) throw new Error('No Amazon account resolved for this SKU')
        await apiPost('/api/listings/update-price', { accountId, sku: t.row.sellerSku, price })
      }
      setSkus(prev => prev.map(x => (x.id === t.row.id ? { ...x, price: String(price), targetMarginPct: null } : x)))
      setToast(`Pushed $${price.toFixed(2)} to ${t.row.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'} (${t.margin}% margin)`)
      setMarginConfirm(null)
      // Pushing dequeues the target margin so it's no longer "unpushed".
      handleSetTargetMargin(t.row.id, null)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to push price')
    } finally {
      setApplyingMargin(false)
    }
  }

  // ── Bulk actions: unified row selection (by msku id) drives calc-template
  //    assignment (all rows) and shipping-template change (FBM Amazon subset). ──
  const [shippingTemplates, setShippingTemplates] = useState<string[]>([])
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkTemplate, setBulkTemplate] = useState('')
  const [changingTemplate, setChangingTemplate] = useState(false)
  const [templateJob, setTemplateJob] = useState<{ processed: number; total: number; updated: number; status: string } | null>(null)
  const [bulkCalcTemplate, setBulkCalcTemplate] = useState('')
  const [assigningCalc, setAssigningCalc] = useState(false)

  // A listing is FBA if Amazon reports the channel as FBA OR it carries an FNSKU
  // (only FBA listings have one) — the channel field can lag, so FNSKU is a
  // reliable fallback.
  const isFba = (s: MarketplaceSku) => s.fulfillmentChannel === 'FBA' || !!s.fnsku
  // Only FBM/MFN Amazon listings have a merchant shipping template.
  const isTemplateRow = (s: MarketplaceSku) => s.marketplace === 'amazon' && !isFba(s)
  const toggleIdSelected = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  async function changeTemplates(skus: string[], templateName: string, accountId: string | null) {
    if (skus.length === 0 || !templateName || changingTemplate) return
    if (!accountId) { setErr('No Amazon account resolved for the shipping-template change'); return }
    setChangingTemplate(true)
    setTemplateJob({ processed: 0, total: skus.length, updated: 0, status: 'RUNNING' })
    try {
      const res = await apiPost('/api/listings/update-template', { accountId, skus, templateName })
      const jobId = res.jobId ?? res.id
      if (!jobId) throw new Error('No job id returned')
      for (;;) {
        await new Promise(r => setTimeout(r, 2500))
        const job = await apiFetch(`/api/listings/update-template?jobId=${jobId}`)
        setTemplateJob({ processed: job.processed ?? 0, total: job.totalSkus ?? skus.length, updated: job.updated ?? 0, status: job.status ?? 'RUNNING' })
        if (job.status === 'COMPLETED' || job.status === 'FAILED') {
          const failed = new Set<string>((job.failedSkus ?? []).map((f: { sku: string }) => f.sku))
          const ok = skus.filter(sk => !failed.has(sk))
          setSkus(prev => prev.map(x => ok.includes(x.sellerSku) ? { ...x, shippingTemplate: templateName } : x))
          setSelectedIds(new Set())
          if (job.status === 'FAILED') setErr(job.errorMessage || 'Shipping template update failed')
          else setToast(`Shipping template applied to ${job.updated}/${skus.length} SKU${skus.length === 1 ? '' : 's'}${failed.size ? ` (${failed.size} failed)` : ''}`)
          break
        }
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Shipping template update failed')
    } finally {
      setChangingTemplate(false)
      setTimeout(() => setTemplateJob(null), 4000)
    }
  }

  function startPriceEdit(s: MarketplaceSku) {
    setEditingPriceId(s.id)
    setPriceEditValue(s.price != null ? parseFloat(s.price).toFixed(2) : '')
    setPriceError(null)
    setTimeout(() => priceInputRef.current?.select(), 0)
  }
  function cancelPriceEdit() {
    setEditingPriceId(null)
    setPriceEditValue('')
    setPriceError(null)
  }

  async function savePrice(s: MarketplaceSku) {
    const newPrice = parseFloat(priceEditValue)
    if (isNaN(newPrice) || newPrice <= 0) { setPriceError('Enter a valid price'); return }
    const min = s.minPrice != null ? parseFloat(s.minPrice) : null
    const max = s.maxPrice != null ? parseFloat(s.maxPrice) : null
    if (min != null && !isNaN(min) && newPrice < min) { setPriceError(`Below min $${min.toFixed(2)}`); return }
    if (max != null && !isNaN(max) && newPrice > max) { setPriceError(`Above max $${max.toFixed(2)}`); return }
    let accountId: string | null = null
    if (s.marketplace === 'amazon') {
      accountId = accountIdFor(s)
      if (!accountId) { setErr('No Amazon account resolved for this SKU'); return }
    }
    setSavingPriceId(s.id)
    setEditingPriceId(null)
    setPriceError(null)
    try {
      if (s.marketplace === 'backmarket') {
        await apiPost('/api/marketplace-skus/backmarket-price', { sellerSku: s.sellerSku, price: newPrice })
      } else {
        await apiPost('/api/listings/update-price', { accountId, sku: s.sellerSku, price: newPrice })
      }
      setSkus(prev => prev.map(x => (x.id === s.id ? { ...x, price: String(newPrice) } : x)))
      setToast(`Updated ${s.sellerSku} → $${newPrice.toFixed(2)}`)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Price update failed')
    } finally {
      setSavingPriceId(null)
    }
  }

  async function refreshPrice(s: MarketplaceSku) {
    let accountId: string | undefined
    if (s.marketplace === 'amazon') {
      accountId = accountIdFor(s) ?? undefined
      if (!accountId) { setErr('No Amazon account resolved for this SKU'); return }
    }
    setRefreshingPriceId(s.id)
    try {
      const res = s.marketplace === 'backmarket'
        ? await apiPost('/api/marketplace-skus/backmarket-refresh-price', { sellerSku: s.sellerSku })
        : await apiPost('/api/listings/refresh-price', { accountId, sku: s.sellerSku, buyBox: true })
      const price = res.price != null ? String(res.price) : null
      setSkus(prev => prev.map(x => (x.id === s.id
        ? {
            ...x,
            price,
            listingStatus: res.listingStatus ?? x.listingStatus,
            ...(s.marketplace === 'amazon'
              ? {
                  asin: res.asin ?? x.asin,
                  itemCondition: res.condition ?? x.itemCondition,
                  buyBoxPrice: res.buyBoxPrice != null ? String(res.buyBoxPrice) : x.buyBoxPrice,
                  buyBoxSeller: res.buyBoxSeller ?? x.buyBoxSeller,
                  buyBoxIsPrime: res.buyBoxIsPrime != null ? res.buyBoxIsPrime : x.buyBoxIsPrime,
                  buyBoxFulfillment: res.buyBoxFulfillment ?? x.buyBoxFulfillment,
                  fbaAvailableQty: res.fbaAvailableQty != null ? res.fbaAvailableQty : x.fbaAvailableQty,
                  fbaTransferQty: res.fbaTransferQty != null ? res.fbaTransferQty : x.fbaTransferQty,
                  fbaReservedQty: res.fbaReservedQty != null ? res.fbaReservedQty : x.fbaReservedQty,
                  fbaInboundQty: res.fbaInboundQty != null ? res.fbaInboundQty : x.fbaInboundQty,
                }
              : {
                  backboxWon: res.backboxWon ?? x.backboxWon,
                  backboxPrice: res.backboxPrice != null ? String(res.backboxPrice) : x.backboxPrice,
                  backboxPriceToWin: res.backboxWon != null ? (res.backboxPriceToWin != null ? String(res.backboxPriceToWin) : null) : x.backboxPriceToWin,
                }),
          }
        : x)))
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Price refresh failed')
    } finally {
      setRefreshingPriceId(null)
    }
  }

  // Bulk: pull the live current price from Amazon for every Amazon SKU and fill
  // the Current Price column. Runs a bounded client-side pool (one request per
  // SKU) so it scales without hitting a serverless timeout; updates each cell as
  // results arrive.
  async function refreshAllPrices() {
    const targets = skus.filter(s => s.marketplace === 'amazon')
    if (targets.length === 0) { setToast('No Amazon SKUs to refresh'); return }
    setRefreshingAllPrices(true)
    setErr('')
    let done = 0
    let failed = 0
    setPriceProgress({ done: 0, total: targets.length })
    let idx = 0
    const CONCURRENCY = 5
    const worker = async () => {
      while (idx < targets.length) {
        const s = targets[idx++]
        const accountId = accountIdFor(s)
        if (!accountId) { failed++; done++; setPriceProgress({ done, total: targets.length }); continue }
        try {
          const res = await apiPost('/api/listings/refresh-price', { accountId, sku: s.sellerSku, buyBox: false })
          const price = res.price != null ? String(res.price) : null
          setSkus(prev => prev.map(x => (x.id === s.id ? { ...x, price, listingStatus: res.listingStatus ?? x.listingStatus, asin: res.asin ?? x.asin } : x)))
        } catch {
          failed++
        }
        done++
        setPriceProgress({ done, total: targets.length })
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker))
    // Refetch so resolved shipping-template names (from the captured group ids) show.
    await loadSkus()
    setRefreshingAllPrices(false)
    setPriceProgress(null)
    setToast(failed > 0
      ? `Pricing refreshed — ${targets.length - failed} updated, ${failed} failed`
      : `Pricing refreshed for ${targets.length} Amazon SKU${targets.length === 1 ? '' : 's'}`)
  }

  // Bulk: refresh live price AND buy box info for the CURRENTLY FILTERED mappings
  // across both marketplaces. Amazon → /listings/refresh-price (buyBox: true);
  // Back Market → /marketplace-skus/backmarket-refresh-price. Runs a bounded
  // client-side pool and updates each row as results arrive.
  async function refreshFilteredPricing() {
    const targets = filteredSkus
    if (targets.length === 0) { setToast('No mappings in the current filter to refresh'); return }
    setRefreshingFiltered(true)
    setErr('')
    let done = 0
    let failed = 0
    setFilteredProgress({ done: 0, total: targets.length })
    let idx = 0
    const CONCURRENCY = 5
    const worker = async () => {
      while (idx < targets.length) {
        const s = targets[idx++]
        try {
          let accountId: string | undefined
          if (s.marketplace === 'amazon') {
            accountId = accountIdFor(s) ?? undefined
            if (!accountId) throw new Error('No Amazon account resolved')
          }
          const res = s.marketplace === 'backmarket'
            ? await apiPost('/api/marketplace-skus/backmarket-refresh-price', { sellerSku: s.sellerSku })
            : await apiPost('/api/listings/refresh-price', { accountId, sku: s.sellerSku, buyBox: true })
          const price = res.price != null ? String(res.price) : null
          setSkus(prev => prev.map(x => (x.id === s.id
            ? {
                ...x,
                price,
                listingStatus: res.listingStatus ?? x.listingStatus,
                ...(s.marketplace === 'amazon'
                  ? {
                      asin: res.asin ?? x.asin,
                      itemCondition: res.condition ?? x.itemCondition,
                      buyBoxPrice: res.buyBoxPrice != null ? String(res.buyBoxPrice) : x.buyBoxPrice,
                      buyBoxSeller: res.buyBoxSeller ?? x.buyBoxSeller,
                  buyBoxIsPrime: res.buyBoxIsPrime != null ? res.buyBoxIsPrime : x.buyBoxIsPrime,
                  buyBoxFulfillment: res.buyBoxFulfillment ?? x.buyBoxFulfillment,
                    }
                  : {
                      backboxWon: res.backboxWon ?? x.backboxWon,
                      backboxPrice: res.backboxPrice != null ? String(res.backboxPrice) : x.backboxPrice,
                    }),
              }
            : x)))
        } catch {
          failed++
        }
        done++
        setFilteredProgress({ done, total: targets.length })
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker))
    setRefreshingFiltered(false)
    setFilteredProgress(null)
    setToast(failed > 0
      ? `Refreshed ${targets.length - failed} of ${targets.length} mapping${targets.length === 1 ? '' : 's'} — ${failed} failed`
      : `Refreshed price & buy box for ${targets.length} mapping${targets.length === 1 ? '' : 's'}`)
  }

  // Export the currently filtered mappings to CSV — one row per mapping, all
  // the key columns flattened (including live qty breakdown when loaded).
  function exportFilteredCsv() {
    const rows = filteredSkus
    if (rows.length === 0) { setToast('No mappings in the current filter to export'); return }
    const headers = [
      'Marketplace', 'Seller SKU', 'Product SKU', 'Description', 'Grade', 'ASIN', 'FNSKU',
      'Condition', 'Fulfillment Channel', 'Listing Status', 'Suspended', 'Sync Qty', 'Default SKU', 'Max Qty',
      'Current Price', 'Min Price', 'Max Price',
      'Buy Box Price', 'Buy Box Seller', 'Back Box Won', 'Back Box Price', 'Back Box Price To Win',
      'Target Margin %', 'Shipping Template', 'SeeSaw', 'SeeSaw Active', 'Simultaneous List', 'BM Listing ID',
      'On Hand', 'Ready For Sale', 'Reserved', 'Pending Orders', 'Pending Payment', 'Available', 'Pushing', 'Avg Unit Cost',
      'Created At',
    ]
    const mpLabel = (m: string) => (m === 'backmarket' ? 'Back Market' : m === 'amazon' ? 'Amazon' : m)
    const yn = (b: boolean | null | undefined) => (b == null ? '' : b ? 'Yes' : 'No')
    const esc = (v: unknown) => {
      if (v == null) return ''
      const s = String(v)
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
    }
    const lines = [headers.join(',')]
    for (const s of rows) {
      const q = qtyMap[s.id]
      // FBA availability is Amazon-managed, so the last-unit strategy / qty-lean
      // flags don't apply to FBA SKUs.
      const fba = isFba(s)
      lines.push([
        mpLabel(s.marketplace), s.sellerSku, s.product?.sku ?? '', s.product?.description ?? '', s.grade?.grade ?? '',
        s.asin ?? '', s.fnsku ?? '',
        s.itemCondition ?? '', s.fulfillmentChannel ?? '', s.listingStatus ?? '', yn(s.suspended), fba ? '' : yn(s.syncQty), fba ? '' : yn(s.isDefaultSku), s.maxQty ?? '',
        s.price ?? '', s.minPrice ?? '', s.maxPrice ?? '',
        s.buyBoxPrice ?? '', s.buyBoxSeller ?? '', yn(s.backboxWon), s.backboxPrice ?? '', s.backboxPriceToWin ?? '',
        s.targetMarginPct ?? '', fba ? '' : (s.shippingTemplate ?? ''), fba ? '' : yn(s.seeSaw), fba ? '' : yn(s.seeSawActive), fba ? '' : yn(s.simulList), s.bmListingId ?? '',
        q?.onHand ?? '', q?.readyForSale ?? '', q?.reserved ?? '', q?.pendingOrders ?? '', q?.pendingPayment ?? '', q?.available ?? '', q?.pushing ?? '', q?.avgUnitCost ?? '',
        s.createdAt ? new Date(s.createdAt).toLocaleString('en-US') : '',
      ].map(esc).join(','))
    }
    const csv = '﻿' + lines.join('\r\n') // BOM so Excel reads UTF-8
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const d = new Date()
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const a = document.createElement('a')
    a.href = url
    a.download = `marketplace-skus-${stamp}.csv`
    a.click()
    URL.revokeObjectURL(url)
    setToast(`Exported ${rows.length} mapping${rows.length === 1 ? '' : 's'}`)
  }

  // Add form state
  const [showForm, setShowForm] = useState(false)
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(null)
  const [grades, setGrades] = useState<GradeOption[]>([])
  const [formGradeId, setFormGradeId] = useState('')
  const [formMarketplace, setFormMarketplace] = useState('amazon')
  const [formAccountId, setFormAccountId] = useState('')
  const [formSellerSku, setFormSellerSku] = useState('')
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    apiFetch('/api/accounts')
      .then((d: { data?: { id: string; isActive: boolean }[] } | { id: string; isActive: boolean }[]) => {
        const list = Array.isArray(d) ? d : (d.data ?? [])
        const active = list.find(a => a.isActive)
        if (active) setActiveAccountId(active.id)
      })
      .catch(() => {})
  }, [])

  const loadSkus = useCallback(async () => {
    try {
      const data = await apiFetch('/api/marketplace-skus')
      // Target margins are page-local: ignore any stored server-side (legacy) and
      // carry over what's been typed this session across in-page reloads.
      setSkus(prev => {
        const local = new Map(prev.map(s => [s.id, s.targetMarginPct]))
        return ((data.data ?? []) as MarketplaceSku[]).map(s => ({ ...s, targetMarginPct: local.get(s.id) ?? null }))
      })
      setShippingTemplates(data.shippingTemplates ?? [])
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to load')
    }
  }, [])

  const loadListings = useCallback(async () => {
    try {
      const data = await apiFetch('/api/marketplace-skus/sync')
      setListings(data.data ?? [])
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to load listings')
    }
  }, [])

  const loadQtyBreakdown = useCallback(async () => {
    try {
      const data = await apiFetch('/api/marketplace-skus/qty-breakdown')
      const map: Record<string, QtyBreakdown> = {}
      for (const b of (data.data ?? []) as QtyBreakdown[]) {
        map[b.mskuId] = b
      }
      setQtyMap(map)
    } catch {
      // Non-critical — don't block the UI
    }
  }, [])

  // The qty-breakdown endpoint recomputes splits across ALL SKUs (several heavy
  // aggregate queries). Toggling fires it repeatedly, so coalesce rapid toggles
  // into a single refetch shortly after the last change instead of one per click.
  const qtyBreakdownTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleQtyBreakdown = useCallback(() => {
    if (qtyBreakdownTimer.current) clearTimeout(qtyBreakdownTimer.current)
    qtyBreakdownTimer.current = setTimeout(() => { loadQtyBreakdown() }, 600)
  }, [loadQtyBreakdown])

  const loadAll = useCallback(async () => {
    setLoading(true)
    await Promise.all([loadSkus(), loadListings(), loadQtyBreakdown()])
    setLoading(false)
  }, [loadSkus, loadListings, loadQtyBreakdown])

  useEffect(() => { loadAll() }, [loadAll])

  // Reset synced listings page when filters change
  useEffect(() => { setSyncPage(1); setMainPage(1) }, [tab, fbaOnly, filterText, viewMode, statusFilter, gradeFilter])

  // Load global grades on mount
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const data = await apiFetch('/api/grades')
        if (!cancelled) {
          setGrades((data.data ?? []).map((g: { id: string; grade: string }) => ({ id: g.id, grade: g.grade })))
        }
      } catch {
        if (!cancelled) setGrades([])
      }
    })()
    return () => { cancelled = true }
  }, [])

  const [syncProgress, setSyncProgress] = useState('')
  const syncPollRef = useRef<ReturnType<typeof setInterval>>()

  useEffect(() => {
    return () => { if (syncPollRef.current) clearInterval(syncPollRef.current) }
  }, [])

  async function handleSync(marketplace: 'amazon' | 'backmarket') {
    setSyncing(marketplace)
    setErr('')
    setSyncProgress('')

    // Back Market streams SSE progress (processed / total).
    if (marketplace === 'backmarket') {
      try {
        const res = await fetch('/api/marketplace-skus/sync', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ marketplace }),
        })
        if (!res.ok || !res.body) throw new Error(await res.text().catch(() => '') || 'Sync failed')
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ''
        let result: { synced?: number; new?: number } | null = null
        let errMsg: string | null = null
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          buf += dec.decode(chunk.value, { stream: true })
          const parts = buf.split('\n\n'); buf = parts.pop() ?? ''
          for (const part of parts) {
            const line = part.split('\n').find(l => l.startsWith('data: '))
            if (!line) continue
            const evt = JSON.parse(line.slice(6))
            if (evt.error) errMsg = evt.error
            else if (typeof evt.processed === 'number' && typeof evt.total === 'number') setSyncProgress(`Syncing: ${evt.processed} / ${evt.total} listings`)
            else if (evt.message) setSyncProgress(evt.message)
            if (evt.done && !evt.error) result = evt
          }
        }
        setSyncProgress(''); setSyncing(null)
        if (errMsg) { setErr(errMsg); return }
        setToast(`Synced ${result?.synced ?? 0} Back Market listings (${result?.new ?? 0} new)`)
        loadAll()
      } catch (e: unknown) {
        setSyncProgress(''); setSyncing(null)
        setErr(e instanceof Error ? e.message : 'Sync failed')
      }
      return
    }

    try {
      const data = await apiPost('/api/marketplace-skus/sync', { marketplace })

      // Amazon sync returns a jobId for background processing
      if (data.jobId && marketplace === 'amazon') {
        setSyncProgress('Starting sync…')
        syncPollRef.current = setInterval(async () => {
          try {
            const res = await fetch(`/api/marketplace-skus/sync?jobId=${data.jobId}`)
            if (!res.ok) return
            const job = await res.json()
            if (job.totalFound > 0) {
              setSyncProgress(`Syncing: ${job.totalUpserted} / ${job.totalFound} listings`)
            }
            if (job.status === 'COMPLETED' || job.status === 'FAILED') {
              if (syncPollRef.current) clearInterval(syncPollRef.current)
              setSyncing(null)
              setSyncProgress('')
              if (job.status === 'COMPLETED') {
                setToast(`Synced ${job.totalUpserted} Amazon listings`)
                loadAll()
              } else {
                setErr(job.errorMessage ?? 'Sync failed')
              }
            }
          } catch { /* ignore polling errors */ }
        }, 2000)
        return
      }

      setToast(`Synced ${data.synced} Amazon listings (${data.new} new)`)
      loadAll()
      setSyncing(null)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Sync failed')
      setSyncing(null)
    }
  }

  const [syncingFba, setSyncingFba] = useState(false)

  async function handleSyncFbaInventory() {
    setSyncingFba(true)
    setErr('')
    try {
      const accounts = await apiFetch('/api/accounts')
      const active = (accounts.data ?? accounts).filter((a: { isActive: boolean }) => a.isActive)
      if (active.length === 0) throw new Error('No active Amazon account found')

      let totalUpdated = 0
      for (const account of active) {
        const res = await apiPost('/api/pricing/sync-fba-inventory', { accountId: account.id })
        totalUpdated += res.updated ?? 0
      }
      setToast(`Synced FBA inventory — ${totalUpdated} listings updated with FNSKU`)
      loadAll()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'FBA inventory sync failed')
    } finally {
      setSyncingFba(false)
    }
  }

  async function handleAdd() {
    if (!selectedProduct) { setErr('Product is required'); return }
    if (!formSellerSku.trim()) { setErr('Seller SKU is required'); return }
    setAdding(true)
    setErr('')
    try {
      await apiPost('/api/marketplace-skus', {
        productId: selectedProduct.id,
        gradeId: formGradeId || null,
        marketplace: formMarketplace,
        accountId: formAccountId.trim() || null,
        sellerSku: formSellerSku.trim(),
      })
      setSelectedProduct(null)
      setFormGradeId('')
      setFormMarketplace('amazon')
      setFormAccountId('')
      setFormSellerSku('')
      setShowForm(false)
      loadAll()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Add failed')
    } finally {
      setAdding(false)
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id)
    try {
      await apiDelete(`/api/marketplace-skus/${id}`)
      loadAll()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setDeletingId(null)
    }
  }

  async function handleToggleSyncQty(id: string, currentValue: boolean) {
    setTogglingIds((prev) => new Set(prev).add(id))
    try {
      const updated = await apiPatch(`/api/marketplace-skus/${id}`, { syncQty: !currentValue })
      setSkus((prev) => prev.map((s) => (s.id === id ? { ...s, syncQty: !currentValue, maxQty: updated.maxQty ?? null } : s)))
      // Immediately push qty for this SKU only when enabling sync
      if (!currentValue) {
        const data = await apiPost('/api/marketplace-skus/push-qty', { mskuId: id })
        const pushed = data.pushed?.[0]
        if (pushed) {
          setToast(`Pushed qty ${pushed.quantity} for ${pushed.sellerSku}`)
        }
      }
      scheduleQtyBreakdown()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Toggle failed')
    } finally {
      setTogglingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  // Suspend Listing: flag it (fast); the server pushes qty (0 on suspend, real qty
  // on resume) to the marketplace in the background.
  async function handleToggleSuspend(id: string, currentValue: boolean) {
    setTogglingIds((prev) => new Set(prev).add(id))
    try {
      await apiPatch(`/api/marketplace-skus/${id}`, { suspended: !currentValue })
      setSkus((prev) => prev.map((s) => (s.id === id ? { ...s, suspended: !currentValue } : s)))
      setToast(!currentValue ? 'Listing suspended — pushing 0 to the marketplace…' : 'Listing resumed — pushing qty to the marketplace…')
      scheduleQtyBreakdown()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Suspend failed')
      setSkus((prev) => prev.map((s) => (s.id === id ? { ...s, suspended: currentValue } : s)))
    } finally {
      setTogglingIds((prev) => { const next = new Set(prev); next.delete(id); return next })
    }
  }

  // Bulk suspend / resume the selected marketplace listings.
  const [bulkSuspending, setBulkSuspending] = useState(false)
  async function bulkSetSuspended(suspended: boolean) {
    const ids = Array.from(selectedIds)
    if (ids.length === 0) return
    setBulkSuspending(true)
    try {
      const data = await apiPost('/api/marketplace-skus/bulk-suspend', { ids, suspended })
      setSkus(prev => prev.map(s => (selectedIds.has(s.id) && (s.marketplace === 'amazon' || s.marketplace === 'backmarket')) ? { ...s, suspended } : s))
      setToast(`${suspended ? 'Suspended' : 'Resumed'} ${data.updated} listing${data.updated === 1 ? '' : 's'} — pushing qty…`)
      scheduleQtyBreakdown()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Bulk suspend failed')
    } finally { setBulkSuspending(false) }
  }

  // Bulk delete the selected mappings (listings stay, just become unmapped).
  const [bulkDeleting, setBulkDeleting] = useState(false)
  async function bulkDelete() {
    const ids = Array.from(selectedIds)
    if (ids.length === 0) return
    if (!window.confirm(`Delete ${ids.length} marketplace SKU mapping${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return
    setBulkDeleting(true)
    try {
      const data = await apiPost('/api/marketplace-skus/bulk-delete', { ids })
      const failed: { sellerSku: string; error: string }[] = data.failed ?? []
      setSelectedIds(new Set())
      setToast(`Deleted ${data.deleted} mapping${data.deleted === 1 ? '' : 's'}`)
      if (failed.length > 0) setErr(`Could not delete ${failed.length}: ${failed.map(f => f.sellerSku).join(', ')}`)
      loadAll()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Bulk delete failed')
    } finally { setBulkDeleting(false) }
  }

  const sameGroupAs = (target: MarketplaceSku) => (s: MarketplaceSku) =>
    s.productId === target.productId && (s.gradeId ?? null) === (target.gradeId ?? null)

  async function handleSetDefaultSku(id: string, value: boolean) {
    try {
      await apiPatch(`/api/marketplace-skus/${id}`, { isDefaultSku: value })
      // Last Unit Lean ↔ SEE-SAW are mutually exclusive (see-saw is the default).
      setSkus(prev => {
        const target = prev.find(s => s.id === id)
        if (!target) return prev
        const inGroup = sameGroupAs(target)
        return prev.map(s => {
          if (s.id === id) return { ...s, isDefaultSku: value, seeSaw: !value, seeSawActive: false, simulList: false }
          if (inGroup(s)) return { ...s, isDefaultSku: value ? false : s.isDefaultSku, seeSaw: !value, seeSawActive: false, simulList: false }
          return s
        })
      })
      scheduleQtyBreakdown()
      setToast(value ? 'Last Unit Lean set — SEE-SAW disabled for this product/grade' : 'Last Unit Lean off — SEE-SAW restored')
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update Last Unit Lean')
    }
  }

  async function handleSetSeeSaw(id: string, value: boolean) {
    try {
      await apiPatch(`/api/marketplace-skus/${id}`, { seeSaw: value })
      setSkus(prev => {
        const target = prev.find(s => s.id === id)
        if (!target) return prev
        const inGroup = sameGroupAs(target)
        return prev.map(s => inGroup(s)
          ? { ...s, seeSaw: value, seeSawActive: false, simulList: false, isDefaultSku: value ? false : s.isDefaultSku }
          : s)
      })
      scheduleQtyBreakdown()
      setToast(value ? 'SEE-SAW enabled for this product/grade' : 'SEE-SAW disabled')
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update SEE-SAW')
    }
  }

  async function handleSetSimulList(id: string, value: boolean) {
    try {
      await apiPatch(`/api/marketplace-skus/${id}`, { simulList: value })
      setSkus(prev => {
        const target = prev.find(s => s.id === id)
        if (!target) return prev
        const inGroup = sameGroupAs(target)
        // Enabling clears lean + see-saw group-wide; disabling restores the see-saw default.
        return prev.map(s => inGroup(s)
          ? { ...s, simulList: value, seeSaw: !value, seeSawActive: false, isDefaultSku: value ? false : s.isDefaultSku }
          : s)
      })
      scheduleQtyBreakdown()
      setToast(value ? 'SIMUL-LIST enabled — last unit lists on all marketplaces' : 'SIMUL-LIST disabled — SEE-SAW restored')
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update SIMUL-LIST')
    }
  }

  // Product+grade groups with >1 actively-syncing listing — the only place the
  // last-unit strategy toggles (SEE-SAW / Last Unit Lean / SIMUL-LIST) are
  // meaningful. Counts LISTINGS, not distinct marketplaces, so two listings for
  // the same SKU+grade qualify even when they're on the same marketplace (e.g.
  // two Amazon listings). Shown regardless of current stock (we're configuring
  // behaviour for when it hits 1 unit).
  const multiListingGroups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of skus) {
      if (!s.syncQty) continue
      if (isFba(s)) continue // FBA isn't a last-unit-strategy participant
      const key = `${s.productId}::${s.gradeId ?? 'null'}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const multi = new Set<string>()
    counts.forEach((n, key) => { if (n > 1) multi.add(key) })
    return multi
  }, [skus])
  // FBA availability is governed by Amazon's warehouses, so FBA SKUs never take
  // part in the last-unit strategy (SEE-SAW / Last Unit Lean / SIMUL-LIST).
  const showStrategyToggles = (s: MarketplaceSku) =>
    !isFba(s) &&
    multiListingGroups.has(`${s.productId}::${s.gradeId ?? 'null'}`)

  async function handlePushQty() {
    setPushing(true)
    setErr('')
    try {
      const data = await apiPost('/api/marketplace-skus/push-qty', {})
      const pushCount = data.pushed?.length ?? 0
      const errCount = data.errors?.length ?? 0
      const feedId = data.feedId ?? null
      const firstError = data.errors?.[0]?.error ?? ''
      if (feedId) console.log('[push-qty] Amazon feedId:', feedId)
      console.log('[push-qty] Full response:', JSON.stringify(data))
      setToast(
        `Pushed ${pushCount} SKU${pushCount !== 1 ? 's' : ''}` +
        (errCount > 0 ? ` (${errCount} error: ${firstError})` : '') +
        (feedId ? ` — feedId: ${feedId}` : ''),
      )
      setLastPushAt(new Date())
      loadQtyBreakdown()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Push failed')
    } finally {
      setPushing(false)
    }
  }

  // Max-qty cap edit (shared by desktop + mobile views). Saves on blur when changed.
  function saveMaxQty(s: MarketplaceSku, input: string) {
    const raw = input.trim()
    const val = raw === '' ? null : Math.max(0, parseInt(raw, 10))
    if (val !== s.maxQty && !(val === null && s.maxQty === null) && !(Number.isNaN(val as number))) {
      apiPatch(`/api/marketplace-skus/${s.id}`, { maxQty: val })
        .then(() => {
          setSkus((prev) => prev.map((sk) => (sk.id === s.id ? { ...sk, maxQty: val } : sk)))
          scheduleQtyBreakdown()
        })
        .catch((err: Error) => setErr(err.message))
    }
  }

  async function handleFetchFnsku(skuRecord: MarketplaceSku) {
    if (!skuRecord.accountId) { setErr('No account ID for this SKU'); return }
    setFetchingFnskuIds(prev => { const next = new Set(prev); next.add(skuRecord.id); return next })
    try {
      const data = await apiFetch(
        `/api/fba-shipments/fetch-fnsku?accountId=${encodeURIComponent(skuRecord.accountId)}&sellerSku=${encodeURIComponent(skuRecord.sellerSku)}`,
      )
      if (data.fnsku) {
        setSkus(prev => prev.map(s => s.id === skuRecord.id ? { ...s, fnsku: data.fnsku } : s))
        setToast(`FNSKU fetched: ${data.fnsku}`)
      } else {
        setErr('FNSKU not available yet — Amazon may still be processing this listing')
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to fetch FNSKU')
    } finally {
      setFetchingFnskuIds(prev => { const next = new Set(prev); next.delete(skuRecord.id); return next })
    }
  }

  // Filter mapped SKUs by tab and search (memoized — recomputes only when its
  // inputs change, not on every unrelated render/toggle).
  const filteredSkus = useMemo(() => skus.filter(s => {
    if (tab !== 'all' && s.marketplace !== tab) return false
    // Amazon sub-filter: FBA SKUs only.
    if (tab === 'amazon' && fbaOnly && !isFba(s)) return false
    if (gradeFilter === 'none') { if (s.gradeId != null) return false }
    else if (gradeFilter !== 'all') { if (s.gradeId !== gradeFilter) return false }
    if (statusFilter !== 'all') {
      // Listing status applies to Amazon + Back Market rows.
      if (s.marketplace !== 'amazon' && s.marketplace !== 'backmarket') return false
      const active = (s.listingStatus ?? '') === 'Active'
      if (statusFilter === 'active' && !active) return false
      if (statusFilter === 'inactive' && active) return false
    }
    if (suspendedFilter === 'suspended' && !s.suspended) return false
    if (suspendedFilter === 'notsuspended' && s.suspended) return false
    if (filterText.trim()) {
      const q = filterText.toLowerCase()
      return (
        s.sellerSku.toLowerCase().includes(q) ||
        s.product.sku.toLowerCase().includes(q) ||
        s.product.description.toLowerCase().includes(q) ||
        (s.grade?.grade ?? '').toLowerCase().includes(q) ||
        (s.accountId ?? '').toLowerCase().includes(q) ||
        (s.asin ?? '').toLowerCase().includes(q) ||
        (s.bmListingId ?? '').toLowerCase().includes(q) ||
        (s.fnsku ?? '').toLowerCase().includes(q)
      )
    }
    return true
  }).sort((a, b) => {
    if (parentSkuSort !== 'none') {
      const cmp = a.product.sku.localeCompare(b.product.sku)
      return parentSkuSort === 'asc' ? cmp : -cmp
    }
    if (readyForSaleSort !== 'none') {
      const av = qtyMap[a.id]?.readyForSale ?? 0
      const bv = qtyMap[b.id]?.readyForSale ?? 0
      return readyForSaleSort === 'desc' ? bv - av : av - bv
    }
    if (createdSort !== 'none') {
      const at = new Date(a.createdAt).getTime()
      const bt = new Date(b.createdAt).getTime()
      return createdSort === 'newest' ? bt - at : at - bt
    }
    if (syncQtySort === 'enabled') return (b.syncQty ? 1 : 0) - (a.syncQty ? 1 : 0)
    if (syncQtySort === 'disabled') return (a.syncQty ? 1 : 0) - (b.syncQty ? 1 : 0)
    return 0
  }), [skus, tab, fbaOnly, gradeFilter, statusFilter, suspendedFilter, filterText, parentSkuSort, readyForSaleSort, createdSort, syncQtySort, qtyMap])

  // O(1) per-row group position lookup, precomputed once — avoids an O(n) filter
  // inside every row's render (which made the list O(n²) to draw).
  const groupPosMap = useMemo(() => {
    const counts = new Map<string, number>()
    const pos = new Map<string, number>()
    for (const s of filteredSkus) {
      if (!s.syncQty) continue
      const key = `${s.productId}:${s.gradeId ?? ''}`
      const n = (counts.get(key) ?? 0) + 1
      counts.set(key, n)
      pos.set(s.id, n)
    }
    return pos
  }, [filteredSkus])

  // Paginate the main list so a toggle re-renders ~100 rows, not ~1,500.
  const mainTotalPages = Math.max(1, Math.ceil(filteredSkus.length / MAIN_PAGE_SIZE))
  const pagedSkus = filteredSkus.slice((mainPage - 1) * MAIN_PAGE_SIZE, mainPage * MAIN_PAGE_SIZE)
  // Keep the main page in range if the filtered set shrinks.
  useEffect(() => { if (mainPage > mainTotalPages) setMainPage(mainTotalPages) }, [mainPage, mainTotalPages])

  // Unified selection (by msku id): every visible row is selectable. Calc-template
  // assignment applies to all selected; shipping-template change to the FBM subset.
  const visibleIds = filteredSkus.map(s => s.id)
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => selectedIds.has(id))
  const toggleAllVisible = () => setSelectedIds(prev => {
    const next = new Set(prev)
    if (allVisibleSelected) visibleIds.forEach(id => next.delete(id))
    else visibleIds.forEach(id => next.add(id))
    return next
  })
  const selectedFbmSkus = filteredSkus.filter(s => selectedIds.has(s.id) && isTemplateRow(s)).map(s => s.sellerSku)

  // Filter synced listings
  const unmappedListings = listings.filter(l => {
    if (l.mskuId) return false // already mapped
    if (tab !== 'all' && l.marketplace !== tab) return false
    if (filterText.trim()) {
      const q = filterText.toLowerCase()
      return (
        l.sellerSku.toLowerCase().includes(q) ||
        (l.title ?? '').toLowerCase().includes(q) ||
        (l.accountId ?? '').toLowerCase().includes(q)
      )
    }
    return true
  })

  const mappedListings = listings.filter(l => {
    if (!l.mskuId) return false
    if (tab !== 'all' && l.marketplace !== tab) return false
    if (filterText.trim()) {
      const q = filterText.toLowerCase()
      return (
        l.sellerSku.toLowerCase().includes(q) ||
        (l.title ?? '').toLowerCase().includes(q) ||
        (l.msku?.product.sku ?? '').toLowerCase().includes(q) ||
        (l.msku?.product.description ?? '').toLowerCase().includes(q) ||
        (l.accountId ?? '').toLowerCase().includes(q)
      )
    }
    return true
  })

  // Count per marketplace
  const counts: Record<string, number> = { all: skus.length }
  for (const s of skus) counts[s.marketplace] = (counts[s.marketplace] ?? 0) + 1

  const unmappedCount = listings.filter(l => !l.mskuId).length

  // Paginate synced listings: unmapped first, then mapped
  const allSyncedListings = [...unmappedListings, ...mappedListings]
  const syncTotalPages = Math.max(1, Math.ceil(allSyncedListings.length / SYNC_PAGE_SIZE))
  const syncPageStart = (syncPage - 1) * SYNC_PAGE_SIZE
  const syncPageEnd = syncPageStart + SYNC_PAGE_SIZE
  const pagedSyncedListings = allSyncedListings.slice(syncPageStart, syncPageEnd)

  return {
    skus, setSkus, listings, setListings, loading, setLoading, err, setErr, toast, setToast, tab, setTab,
    fbaOnly, setFbaOnly, viewMode, setViewMode, deletingId, setDeletingId, filterText, setFilterText,
    gradeFilter, setGradeFilter, statusFilter, setStatusFilter, suspendedFilter, setSuspendedFilter, syncing,
    setSyncing, pushing, setPushing, lastPushAt, setLastPushAt, togglingIds, setTogglingIds,
    fetchingFnskuIds, setFetchingFnskuIds, syncQtySort, setSyncQtySort, createdSort, setCreatedSort,
    readyForSaleSort, setReadyForSaleSort, parentSkuSort, setParentSkuSort, syncPage, setSyncPage,
    SYNC_PAGE_SIZE, mainPage, setMainPage, MAIN_PAGE_SIZE, qtyMap, setQtyMap, activeAccountId,
    setActiveAccountId, editingPriceId, setEditingPriceId, priceEditValue, setPriceEditValue, priceError,
    setPriceError, savingPriceId, setSavingPriceId, refreshingPriceId, setRefreshingPriceId,
    refreshingAllPrices, setRefreshingAllPrices, priceProgress, setPriceProgress, refreshingFiltered,
    setRefreshingFiltered, filteredProgress, setFilteredProgress, priceInputRef, accountIdFor, marginConfirm,
    setMarginConfirm, marginDetail, setMarginDetail, applyingMargin, setApplyingMargin, calcTemplates,
    setCalcTemplates, showTemplates, setShowTemplates, templateById, loadCalcTemplates, handleSetTemplate,
    bulkAssignCalcTemplate, handleSetTargetMargin, clearingTargets, setClearingTargets, clearUnpushedTargets,
    applyTargetPrice, shippingTemplates, setShippingTemplates, selectedIds, setSelectedIds, bulkTemplate,
    setBulkTemplate, changingTemplate, setChangingTemplate, templateJob, setTemplateJob, bulkCalcTemplate,
    setBulkCalcTemplate, assigningCalc, setAssigningCalc, isFba, isTemplateRow, toggleIdSelected,
    changeTemplates, startPriceEdit, cancelPriceEdit, savePrice, refreshPrice, refreshAllPrices,
    refreshFilteredPricing, exportFilteredCsv, showForm, setShowForm, selectedProduct, setSelectedProduct,
    grades, setGrades, formGradeId, setFormGradeId, formMarketplace, setFormMarketplace, formAccountId,
    setFormAccountId, formSellerSku, setFormSellerSku, adding, setAdding, loadSkus, loadListings,
    loadQtyBreakdown, qtyBreakdownTimer, scheduleQtyBreakdown, loadAll, syncProgress, setSyncProgress,
    syncPollRef, handleSync, syncingFba, setSyncingFba, handleSyncFbaInventory, handleAdd, handleDelete,
    handleToggleSyncQty, handleToggleSuspend, bulkSuspending, setBulkSuspending, bulkSetSuspended,
    bulkDeleting, setBulkDeleting, bulkDelete, sameGroupAs, handleSetDefaultSku, handleSetSeeSaw,
    handleSetSimulList, multiListingGroups, showStrategyToggles, handlePushQty, handleFetchFnsku, saveMaxQty,
    filteredSkus, groupPosMap, mainTotalPages, pagedSkus, visibleIds, allVisibleSelected, toggleAllVisible,
    selectedFbmSkus, unmappedListings, mappedListings, counts, unmappedCount, allSyncedListings,
    syncTotalPages, syncPageStart, syncPageEnd, pagedSyncedListings
  }
}

export default function MarketplaceSkuManager() {
  const {
    skus, setSkus, listings, setListings, loading, setLoading, err, setErr, toast, setToast, tab, setTab,
    fbaOnly, setFbaOnly, viewMode, setViewMode, deletingId, setDeletingId, filterText, setFilterText,
    gradeFilter, setGradeFilter, statusFilter, setStatusFilter, suspendedFilter, setSuspendedFilter, syncing,
    setSyncing, pushing, setPushing, lastPushAt, setLastPushAt, togglingIds, setTogglingIds,
    fetchingFnskuIds, setFetchingFnskuIds, syncQtySort, setSyncQtySort, createdSort, setCreatedSort,
    readyForSaleSort, setReadyForSaleSort, parentSkuSort, setParentSkuSort, syncPage, setSyncPage,
    SYNC_PAGE_SIZE, mainPage, setMainPage, MAIN_PAGE_SIZE, qtyMap, setQtyMap, activeAccountId,
    setActiveAccountId, editingPriceId, setEditingPriceId, priceEditValue, setPriceEditValue, priceError,
    setPriceError, savingPriceId, setSavingPriceId, refreshingPriceId, setRefreshingPriceId,
    refreshingAllPrices, setRefreshingAllPrices, priceProgress, setPriceProgress, refreshingFiltered,
    setRefreshingFiltered, filteredProgress, setFilteredProgress, priceInputRef, accountIdFor, marginConfirm,
    setMarginConfirm, marginDetail, setMarginDetail, applyingMargin, setApplyingMargin, calcTemplates,
    setCalcTemplates, showTemplates, setShowTemplates, templateById, loadCalcTemplates, handleSetTemplate,
    bulkAssignCalcTemplate, handleSetTargetMargin, clearingTargets, setClearingTargets, clearUnpushedTargets,
    applyTargetPrice, shippingTemplates, setShippingTemplates, selectedIds, setSelectedIds, bulkTemplate,
    setBulkTemplate, changingTemplate, setChangingTemplate, templateJob, setTemplateJob, bulkCalcTemplate,
    setBulkCalcTemplate, assigningCalc, setAssigningCalc, isFba, isTemplateRow, toggleIdSelected,
    changeTemplates, startPriceEdit, cancelPriceEdit, savePrice, refreshPrice, refreshAllPrices,
    refreshFilteredPricing, exportFilteredCsv, showForm, setShowForm, selectedProduct, setSelectedProduct,
    grades, setGrades, formGradeId, setFormGradeId, formMarketplace, setFormMarketplace, formAccountId,
    setFormAccountId, formSellerSku, setFormSellerSku, adding, setAdding, loadSkus, loadListings,
    loadQtyBreakdown, qtyBreakdownTimer, scheduleQtyBreakdown, loadAll, syncProgress, setSyncProgress,
    syncPollRef, handleSync, syncingFba, setSyncingFba, handleSyncFbaInventory, handleAdd, handleDelete,
    handleToggleSyncQty, handleToggleSuspend, bulkSuspending, setBulkSuspending, bulkSetSuspended,
    bulkDeleting, setBulkDeleting, bulkDelete, sameGroupAs, handleSetDefaultSku, handleSetSeeSaw,
    handleSetSimulList, multiListingGroups, showStrategyToggles, handlePushQty, handleFetchFnsku, saveMaxQty,
    filteredSkus, groupPosMap, mainTotalPages, pagedSkus, visibleIds, allVisibleSelected, toggleAllVisible,
    selectedFbmSkus, unmappedListings, mappedListings, counts, unmappedCount, allSyncedListings,
    syncTotalPages, syncPageStart, syncPageEnd, pagedSyncedListings
  } = useMarketplaceSkuManager()
  return (
    <div className="flex-1 overflow-auto px-6 py-4 space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-2">
        {/* Row 1: filters + primary action */}
        <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={filterText}
            onChange={e => setFilterText(e.target.value)}
            placeholder="Filter SKUs…"
            className="h-9 w-64 rounded-md border border-gray-300 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue"
          />
        </div>
        <select
          value={gradeFilter}
          onChange={e => setGradeFilter(e.target.value)}
          title="Filter by grade"
          className="h-9 rounded-md border border-gray-300 px-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amazon-blue"
        >
          <option value="all">All grades</option>
          <option value="none">No grade</option>
          {grades.map(g => (
            <option key={g.id} value={g.id}>Grade {g.grade}</option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={e => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
          title="Filter by Amazon listing status"
          className="h-9 rounded-md border border-gray-300 px-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amazon-blue"
        >
          <option value="all">All statuses</option>
          <option value="active">Active only</option>
          <option value="inactive">Inactive only</option>
        </select>
        <select
          value={suspendedFilter}
          onChange={e => setSuspendedFilter(e.target.value as 'all' | 'suspended' | 'notsuspended')}
          title="Filter by suspended state"
          className="h-9 rounded-md border border-gray-300 px-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amazon-blue"
        >
          <option value="all">All listings</option>
          <option value="suspended">Suspended only</option>
          <option value="notsuspended">Not suspended</option>
        </select>
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setShowForm(v => !v)}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-md bg-amazon-blue text-white text-xs font-semibold hover:bg-amazon-blue/90 whitespace-nowrap"
        >
          <Plus size={14} />
          Add SKU
        </button>
        </div>

        {/* Row 2: actions */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleSync('amazon')}
            disabled={syncing !== null}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-orange-300 text-orange-700 text-xs font-medium hover:bg-orange-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw size={13} className={clsx(syncing === 'amazon' && 'animate-spin')} />
            Sync Amazon
          </button>
          <button
            type="button"
            onClick={() => handleSync('backmarket')}
            disabled={syncing !== null}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-green-300 text-green-700 text-xs font-medium hover:bg-green-50 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw size={13} className={clsx(syncing === 'backmarket' && 'animate-spin')} />
            Sync Back Market
          </button>
          <button
            type="button"
            onClick={handleSyncFbaInventory}
            disabled={syncing !== null || syncingFba}
            title="Sync FBA inventory"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-blue-300 text-blue-700 text-xs font-medium hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Package size={13} className={clsx(syncingFba && 'animate-pulse')} />
            {syncingFba ? 'Syncing FBA…' : 'Sync FBA'}
          </button>
          <button
            type="button"
            onClick={handlePushQty}
            disabled={pushing}
            title="Push quantities to marketplaces"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-blue-300 text-blue-700 text-xs font-medium hover:bg-blue-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Upload size={13} className={clsx(pushing && 'animate-pulse')} />
            {pushing ? 'Pushing…' : 'Push Qty'}
          </button>
          <button
            type="button"
            onClick={refreshAllPrices}
            disabled={refreshingAllPrices}
            title="Pull the current live price from Amazon for every Amazon SKU and fill the Current Price column"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-amazon-blue text-amazon-blue text-xs font-medium hover:bg-amazon-blue/5 disabled:opacity-50 whitespace-nowrap"
          >
            <DollarSign size={13} className={clsx(refreshingAllPrices && 'animate-pulse')} />
            {refreshingAllPrices && priceProgress
              ? `Pricing… ${priceProgress.done}/${priceProgress.total}`
              : 'Get Pricing'}
          </button>
          <button
            type="button"
            onClick={refreshFilteredPricing}
            disabled={refreshingFiltered || filteredSkus.length === 0}
            title="Refresh live price and buy box info (Amazon & Back Market) for every mapping in the current filter"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-amazon-blue text-amazon-blue text-xs font-medium hover:bg-amazon-blue/5 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw size={13} className={clsx(refreshingFiltered && 'animate-spin')} />
            {refreshingFiltered && filteredProgress
              ? `Refreshing… ${filteredProgress.done}/${filteredProgress.total}`
              : `Refresh Filtered${filteredSkus.length ? ` (${filteredSkus.length})` : ''}`}
          </button>
          <button
            type="button"
            onClick={exportFilteredCsv}
            disabled={filteredSkus.length === 0}
            title="Export the current filtered view to CSV — one row per mapping"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-gray-300 text-gray-700 text-xs font-medium hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Download size={13} className="text-gray-500" />
            {`Export${filteredSkus.length ? ` (${filteredSkus.length})` : ''}`}
          </button>
          <button
            type="button"
            onClick={() => setShowTemplates(true)}
            title="Calculation Templates"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-gray-300 text-gray-700 text-xs font-medium hover:bg-gray-50 whitespace-nowrap"
          >
            <Tags size={13} className="text-gray-500" />
            Templates
          </button>
          <button
            type="button"
            onClick={clearUnpushedTargets}
            disabled={clearingTargets}
            title="Clear target margins that were set but never pushed (they also auto-expire after 30 min)"
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-gray-300 text-gray-700 text-xs font-medium hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Eraser size={13} className="text-gray-500" />
            Clear Targets
          </button>

          {syncProgress && (
            <span className="inline-flex items-center gap-1.5 text-xs text-orange-600 font-medium animate-pulse">
              <Loader2 size={12} className="animate-spin" />{syncProgress}
            </span>
          )}
        </div>
      </div>

      {lastPushAt && (
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <Upload size={12} className="text-green-500" />
          <span>Last Qty Push: <span className="font-medium text-gray-700">{lastPushAt.toLocaleString()}</span></span>
        </div>
      )}

      {err && <ErrorBanner msg={err} onClose={() => setErr('')} />}
      {toast && <SuccessToast msg={toast} onClose={() => setToast('')} />}

      {marginConfirm && (
        <TargetMarginConfirmModal
          t={marginConfirm}
          currentPrice={marginConfirm.row.price}
          saving={applyingMargin}
          onClose={() => setMarginConfirm(null)}
          onConfirm={applyTargetPrice}
        />
      )}

      {marginDetail && (
        <MarginBreakdownModal d={marginDetail} onClose={() => setMarginDetail(null)} />
      )}

      {showTemplates && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowTemplates(false)}>
          <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3 border-b">
              <h2 className="text-base font-semibold text-gray-900">Calculation Templates</h2>
              <button onClick={() => setShowTemplates(false)} className="p-1 rounded hover:bg-gray-100"><X size={18} className="text-gray-500" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">
              <CalculationTemplateManager onChanged={loadCalcTemplates} />
            </div>
          </div>
        </div>
      )}

      {/* Add form */}
      {showForm && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-[1fr_140px_140px_1fr_1fr] gap-3 items-end">
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Product <span className="text-red-500">*</span></label>
              <ProductSearchInput
                selected={selectedProduct}
                onSelect={setSelectedProduct}
                onClear={() => setSelectedProduct(null)}
              />
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Grade</label>
              <select
                value={formGradeId}
                onChange={e => setFormGradeId(e.target.value)}
                disabled={!selectedProduct}
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:bg-gray-100 disabled:text-gray-400"
              >
                <option value="">— No grade —</option>
                {grades.map(g => (
                  <option key={g.id} value={g.id}>{g.grade}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Marketplace <span className="text-red-500">*</span></label>
              <select
                value={formMarketplace}
                onChange={e => setFormMarketplace(e.target.value)}
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue"
              >
                <option value="amazon">Amazon</option>
                <option value="backmarket">Back Market</option>
                <option value="wholesale">Wholesale</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Account ID</label>
              <input
                type="text"
                value={formAccountId}
                onChange={e => setFormAccountId(e.target.value)}
                placeholder="optional"
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-amazon-blue"
              />
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Seller SKU <span className="text-red-500">*</span></label>
              <input
                type="text"
                value={formSellerSku}
                onChange={e => setFormSellerSku(e.target.value)}
                placeholder="IP14P-128-BLK-A"
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-amazon-blue"
              />
            </div>
          </div>
          <div className="flex gap-2 justify-end">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="h-8 px-4 rounded border border-gray-300 text-xs text-gray-600 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleAdd}
              disabled={adding}
              className="h-8 px-4 rounded bg-amazon-blue text-white text-xs font-medium hover:bg-amazon-blue/90 disabled:opacity-60"
            >
              {adding ? 'Adding…' : 'Add SKU'}
            </button>
          </div>
        </div>
      )}

      {/* View mode toggle + Tabs */}
      <div className="flex items-center gap-4 border-b border-gray-200">
        <div className="flex items-center gap-1">
          {TABS.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={clsx(
                'px-4 py-2 text-sm font-medium border-b-2 transition-colors -mb-px',
                tab === t.key
                  ? 'border-amazon-blue text-amazon-blue'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300',
              )}
            >
              {t.label}
              {counts[t.key] != null && (
                <span className="ml-1.5 text-[10px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded-full">
                  {counts[t.key]}
                </span>
              )}
            </button>
          ))}
          {/* Amazon sub-filter — FBA availability is Amazon-managed. */}
          {tab === 'amazon' && (
            <button
              type="button"
              onClick={() => setFbaOnly(v => !v)}
              title="Show only FBA (Amazon-fulfilled) SKUs"
              className={clsx(
                'ml-2 self-center inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-colors',
                fbaOnly ? 'bg-blue-100 text-blue-700 border-blue-300' : 'border-gray-300 text-gray-500 hover:text-gray-700 hover:bg-gray-50',
              )}
            >
              FBA Only
              <span className={clsx('text-[10px] px-1 rounded-full', fbaOnly ? 'bg-blue-200 text-blue-800' : 'bg-gray-100 text-gray-500')}>
                {skus.filter(s => s.marketplace === 'amazon' && isFba(s)).length}
              </span>
            </button>
          )}
        </div>

        <div className="flex-1" />

        {/* Mapped / Synced toggle */}
        <div className="flex items-center gap-1 bg-gray-100 rounded-md p-0.5">
          <button
            type="button"
            onClick={() => setViewMode('mapped')}
            className={clsx(
              'px-3 py-1.5 text-xs font-medium rounded transition-colors',
              viewMode === 'mapped'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700',
            )}
          >
            Mapped SKUs
          </button>
          <button
            type="button"
            onClick={() => setViewMode('synced')}
            className={clsx(
              'px-3 py-1.5 text-xs font-medium rounded transition-colors',
              viewMode === 'synced'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700',
            )}
          >
            Synced Listings
            {unmappedCount > 0 && (
              <span className="ml-1.5 text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full">
                {unmappedCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="py-20 text-center text-sm text-gray-400">Loading…</div>
      ) : viewMode === 'mapped' ? (
        /* ─── Mapped SKUs Table ─── */
        filteredSkus.length === 0 ? (
          <div className="py-20 text-center">
            <Tags size={36} className="mx-auto text-gray-200 mb-3" />
            <p className="text-sm font-medium text-gray-400">
              {filterText ? 'No SKUs match your filter' : 'No marketplace SKUs yet'}
            </p>
            {!filterText && !showForm && (
              <button
                type="button"
                onClick={() => setShowForm(true)}
                className="mt-3 text-sm text-amazon-blue hover:underline"
              >
                Add your first marketplace SKU
              </button>
            )}
          </div>
        ) : (
          <>
          {(selectedIds.size > 0 || templateJob) && (
            <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-amazon-blue/30 bg-amazon-blue/5 px-4 py-2.5">
              <span className="text-sm font-medium text-gray-700">
                {selectedIds.size} SKU{selectedIds.size === 1 ? '' : 's'} selected
              </span>

              {/* Calc template — applies to every selected row, any marketplace */}
              <span className="text-xs text-gray-500">→ calc template:</span>
              <select
                value={bulkCalcTemplate}
                onChange={(e) => setBulkCalcTemplate(e.target.value)}
                disabled={assigningCalc}
                className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amazon-blue disabled:opacity-50"
              >
                <option value="">Choose template…</option>
                <option value="__none__">— None (clear) —</option>
                {calcTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button
                type="button"
                onClick={() => bulkAssignCalcTemplate(Array.from(selectedIds), bulkCalcTemplate === '__none__' ? null : bulkCalcTemplate)}
                disabled={assigningCalc || !bulkCalcTemplate || selectedIds.size === 0}
                className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90 disabled:opacity-50"
              >
                {assigningCalc ? <RefreshCw size={14} className="animate-spin" /> : <Tags size={14} />}
                Assign to {selectedIds.size}
              </button>

              {/* Shipping template — FBM Amazon rows only */}
              {selectedFbmSkus.length > 0 && (
                <>
                  <span className="text-xs text-gray-500 border-l border-gray-300 pl-3">→ shipping ({selectedFbmSkus.length} FBM):</span>
                  <select
                    value={bulkTemplate}
                    onChange={(e) => setBulkTemplate(e.target.value)}
                    disabled={changingTemplate}
                    className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-amazon-blue disabled:opacity-50"
                  >
                    <option value="">Choose template…</option>
                    {shippingTemplates.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() => changeTemplates(selectedFbmSkus, bulkTemplate, activeAccountId)}
                    disabled={changingTemplate || !bulkTemplate || selectedFbmSkus.length === 0}
                    className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-white border border-amazon-blue text-amazon-blue text-sm font-medium hover:bg-amazon-blue/10 disabled:opacity-50"
                  >
                    {changingTemplate ? <RefreshCw size={14} className="animate-spin" /> : <Tags size={14} />}
                    Apply to {selectedFbmSkus.length}
                  </button>
                </>
              )}

              {/* Bulk suspend / resume (Amazon + Back Market rows) */}
              <div className="flex items-center gap-1.5 border-l border-gray-300 pl-3">
                <button
                  type="button"
                  onClick={() => bulkSetSuspended(true)}
                  disabled={bulkSuspending || selectedIds.size === 0}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-white border border-red-300 text-red-600 text-sm font-medium hover:bg-red-50 disabled:opacity-50"
                >
                  {bulkSuspending ? <RefreshCw size={14} className="animate-spin" /> : <Ban size={14} />}
                  Suspend
                </button>
                <button
                  type="button"
                  onClick={() => bulkSetSuspended(false)}
                  disabled={bulkSuspending || selectedIds.size === 0}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-white border border-emerald-300 text-emerald-700 text-sm font-medium hover:bg-emerald-50 disabled:opacity-50"
                >
                  <Check size={14} /> Resume
                </button>
              </div>

              {/* Bulk delete mappings */}
              <div className="flex items-center border-l border-gray-300 pl-3">
                <button
                  type="button"
                  onClick={bulkDelete}
                  disabled={bulkDeleting || selectedIds.size === 0}
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-md bg-red-600 text-white text-sm font-medium hover:bg-red-700 disabled:opacity-50"
                >
                  {bulkDeleting ? <RefreshCw size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  Delete selected
                </button>
              </div>

              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                disabled={changingTemplate || assigningCalc}
                className="text-xs text-gray-500 hover:text-gray-700"
              >
                Clear
              </button>
              {templateJob && (
                <span className="ml-auto text-xs font-medium text-gray-600">
                  {templateJob.status === 'COMPLETED'
                    ? `Done — ${templateJob.updated}/${templateJob.total} updated`
                    : templateJob.status === 'FAILED'
                      ? 'Failed'
                      : `Applying… ${templateJob.processed}/${templateJob.total}`}
                </span>
              )}
            </div>
          )}
          <div className="overflow-visible rounded-lg border border-gray-200 bg-white">
            <table className="min-w-full text-[11px] tabular-nums
              [&_th]:!px-2 [&_th]:!py-1.5 [&_td]:!px-2 [&_td]:!py-1
              [&_thead_th]:sticky [&_thead_th]:top-0 [&_thead_th]:z-10
              [&_thead_th]:bg-white dark:[&_thead_th]:bg-gray-900
              [&_thead_th]:!text-[10px] [&_thead_th]:!font-semibold [&_thead_th]:!text-gray-400 [&_thead_th]:!tracking-normal
              [&_thead_th]:border-b [&_thead_th]:border-gray-200 dark:[&_thead_th]:border-gray-700">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-200">
                  <th className="px-2 py-2 w-8 text-center">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      disabled={visibleIds.length === 0}
                      title="Select all listings on this page"
                      className="rounded border-gray-300 text-amazon-blue focus:ring-amazon-blue disabled:opacity-40"
                    />
                  </th>
                  <th className="text-left" title="Seller SKU · ASIN (links to Amazon) / Back Market ID · FNSKU">SKU</th>
                  <th className="text-left" title="Parent product SKU · description · grade · condition · marketplace · created date">
                    <span className="inline-flex items-center gap-2">
                      <button onClick={() => { setParentSkuSort(s => s === 'none' ? 'asc' : s === 'asc' ? 'desc' : 'none'); setCreatedSort('none'); setSyncQtySort('none'); setReadyForSaleSort('none') }}
                        className="inline-flex items-center gap-0.5 hover:text-gray-700 transition-colors">
                        Product
                        {parentSkuSort === 'asc' && <span className="text-amazon-blue" title="A → Z">▲</span>}
                        {parentSkuSort === 'desc' && <span className="text-amazon-blue" title="Z → A">▼</span>}
                        {parentSkuSort === 'none' && <span className="text-gray-300">⇅</span>}
                      </button>
                      <button onClick={() => { setCreatedSort(s => s === 'none' ? 'newest' : s === 'newest' ? 'oldest' : 'none'); setSyncQtySort('none'); setReadyForSaleSort('none'); setParentSkuSort('none') }}
                        className="inline-flex items-center gap-0.5 font-normal text-gray-300 hover:text-gray-600 transition-colors" title="Sort by created date">
                        · date
                        {createdSort === 'newest' && <span className="text-amazon-blue" title="Newest first">▼</span>}
                        {createdSort === 'oldest' && <span className="text-amazon-blue" title="Oldest first">▲</span>}
                        {createdSort === 'none' && <span>⇅</span>}
                      </button>
                    </span>
                  </th>
                  <th className="text-right" title="Current listing price (click to edit & push to that marketplace; Amazon rows have a live-refresh icon) with listing status light.">Price</th>
                  <th className="text-right" title="Amazon Buy Box (winner price + seller) or Back Market BackBox (winning price; ✓ if we hold it). Refreshed every 30 min.">Buy/Back Box</th>
                  <th className="text-left" title="Calculation template · avg landed cost · target net margin · net margin at current price.">Margin</th>
                  <th className="text-left" title="Merchant shipping template (FBM/MFN) · SEE-SAW · Last Unit Lean · SIMUL-LIST last-unit strategy.">Strategy</th>
                  <th className="text-center" title="Sync-qty toggle · max qty · ready-for-sale on-hand · qty currently pushing.">
                    <span className="inline-flex items-center gap-2">
                      <button onClick={() => { setSyncQtySort(s => s === 'none' ? 'enabled' : s === 'enabled' ? 'disabled' : 'none'); setCreatedSort('none'); setReadyForSaleSort('none'); setParentSkuSort('none') }}
                        className="inline-flex items-center gap-0.5 hover:text-gray-700 transition-colors">
                        Qty
                        {syncQtySort === 'enabled' && <span className="text-green-600">▼</span>}
                        {syncQtySort === 'disabled' && <span className="text-red-500">▲</span>}
                        {syncQtySort === 'none' && <span className="text-gray-300">⇅</span>}
                      </button>
                      <button onClick={() => { setReadyForSaleSort(s => s === 'none' ? 'desc' : s === 'desc' ? 'asc' : 'none'); setCreatedSort('none'); setSyncQtySort('none'); setParentSkuSort('none') }}
                        className="inline-flex items-center gap-0.5 font-normal text-gray-300 hover:text-gray-600 transition-colors" title="Sort by ready-for-sale on-hand">
                        · rfs
                        {readyForSaleSort === 'desc' && <span className="text-amazon-blue" title="Most first">▼</span>}
                        {readyForSaleSort === 'asc' && <span className="text-amazon-blue" title="Least first">▲</span>}
                        {readyForSaleSort === 'none' && <span>⇅</span>}
                      </button>
                    </span>
                  </th>
                  <th className="px-3 py-2 w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {pagedSkus.map(s => (
                  <tr key={s.id} className={clsx('group align-top transition-colors', isFba(s) ? 'bg-blue-50/60 hover:bg-blue-100/70' : 'odd:bg-white even:bg-gray-50/50 hover:bg-amazon-blue/5')}>
                    <td className="px-2 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(s.id)}
                        onChange={() => toggleIdSelected(s.id)}
                        className="rounded border-gray-300 text-amazon-blue focus:ring-amazon-blue"
                      />
                    </td>
                    {/* SKU: seller sku · asin/bmid · fnsku */}
                    <td className="align-top">
                      <div className="flex flex-col gap-0.5 leading-tight">
                        <span className="font-mono text-xs font-medium text-gray-900 inline-flex items-center gap-1.5">
                          {s.sellerSku}
                          {s.suspended && <span className="inline-flex items-center gap-0.5 rounded bg-red-100 text-red-700 border border-red-200 px-1 py-px text-[9px] font-bold uppercase tracking-wide"><Ban size={9} /> Suspended</span>}
                        </span>
                        <span className="font-mono text-[11px] text-gray-500">
                          {s.asin
                            ? <a href={`https://www.amazon.com/dp/${s.asin}`} target="_blank" rel="noopener noreferrer" className="text-amazon-blue hover:underline">{s.asin}</a>
                            : (s.bmListingId ?? '—')}
                        </span>
                        {(s.fnsku || (s.marketplace === 'amazon' && s.accountId && isFba(s))) && (
                          <span className="font-mono text-[10px] text-gray-400">
                            {s.fnsku ? s.fnsku : (
                              <button
                                type="button"
                                disabled={fetchingFnskuIds.has(s.id)}
                                onClick={() => handleFetchFnsku(s)}
                                className="inline-flex items-center gap-1 rounded bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                              >
                                {fetchingFnskuIds.has(s.id) ? (
                                  <><RefreshCw size={10} className="animate-spin" /> Fetching…</>
                                ) : (
                                  'Get FNSKU'
                                )}
                              </button>
                            )}
                          </span>
                        )}
                      </div>
                    </td>
                    {/* Product: parent sku + badges · description · grade · condition · created */}
                    <td className="align-top max-w-[260px]">
                      <div className="flex flex-col gap-0.5 leading-snug">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs text-gray-700">{s.product.sku}</span>
                          <span className={clsx(
                            'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium capitalize',
                            s.marketplace === 'amazon' && 'bg-orange-100 text-orange-700',
                            s.marketplace === 'backmarket' && 'bg-green-100 text-green-700',
                            s.marketplace === 'wholesale' && 'bg-blue-100 text-blue-700',
                          )}>
                            {s.marketplace === 'backmarket' ? 'Back Market' : s.marketplace}
                          </span>
                          {isFba(s) && (
                            <span className="inline-flex items-center rounded-full bg-blue-100 px-1.5 py-0.5 text-[9px] font-semibold text-blue-700">FBA</span>
                          )}
                        </div>
                        <span className="text-[11px] text-gray-500 whitespace-normal break-words">{s.product.description}</span>
                        <div className="flex items-center gap-1.5 text-[10px] text-gray-400 whitespace-nowrap">
                          <span>Grade {s.grade?.grade ?? '—'}</span>
                          <span>·</span>
                          <span>{s.itemCondition ?? '—'}</span>
                          <span>·</span>
                          <span title={new Date(s.createdAt).toLocaleString()}>{new Date(s.createdAt).toLocaleDateString()}</span>
                        </div>
                      </div>
                    </td>
                    {/* Price + listing status */}
                    <td className="align-top text-right whitespace-nowrap">
                      <div className="flex flex-col items-end gap-1">
                      {s.marketplace !== 'amazon' && s.marketplace !== 'backmarket' ? (
                        <span className="text-gray-300 text-xs">—</span>
                      ) : editingPriceId === s.id ? (
                        <div className="inline-flex items-center gap-1 justify-end">
                          <span className="text-gray-400 text-xs">$</span>
                          <input
                            ref={priceInputRef}
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={priceEditValue}
                            onChange={(e) => { setPriceEditValue(e.target.value); setPriceError(null) }}
                            onKeyDown={(e) => { if (e.key === 'Enter') savePrice(s); if (e.key === 'Escape') cancelPriceEdit() }}
                            className={clsx(
                              'w-20 text-right text-xs font-mono border rounded px-1.5 py-0.5 focus:outline-none focus:ring-2',
                              priceError ? 'border-red-300 focus:ring-red-300' : 'border-amazon-blue focus:ring-amazon-blue/30',
                            )}
                            autoFocus
                          />
                          <button onClick={() => savePrice(s)} className="text-green-600 hover:text-green-800 p-0.5" title={`Save (pushes to ${s.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'})`}><Check size={14} /></button>
                          <button onClick={cancelPriceEdit} className="text-gray-400 hover:text-gray-600 p-0.5" title="Cancel"><X size={14} /></button>
                          {priceError && <span className="text-[10px] text-red-500">{priceError}</span>}
                        </div>
                      ) : savingPriceId === s.id ? (
                        <Loader2 size={13} className="animate-spin text-gray-400 inline" />
                      ) : (
                        <div className="inline-flex items-center gap-1.5 justify-end">
                          <button
                            onClick={() => startPriceEdit(s)}
                            className="font-mono text-xs text-gray-900 hover:text-amazon-blue hover:underline"
                            title={`Click to edit price (pushes to ${s.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'})`}
                          >
                            {s.price != null ? `$${parseFloat(s.price).toFixed(2)}` : '—'}
                          </button>
                          {(s.marketplace === 'amazon' || s.marketplace === 'backmarket') && (
                            <button
                              onClick={() => refreshPrice(s)}
                              disabled={refreshingPriceId === s.id}
                              className="text-gray-400 hover:text-amazon-blue p-0.5 disabled:opacity-50"
                              title={isFba(s)
                                ? 'Pull live price + FBA inventory (available / FC transfer / reserved) from Amazon'
                                : `Pull the current live price from ${s.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'}`}
                            >
                              <RefreshCw size={12} className={clsx(refreshingPriceId === s.id && 'animate-spin')} />
                            </button>
                          )}
                        </div>
                      )}
                      {(s.marketplace === 'amazon' || s.marketplace === 'backmarket') && (
                        <span
                          className="inline-flex items-center gap-1.5"
                          title={s.listingStatus
                            ? `${s.marketplace === 'backmarket' ? 'Back Market' : 'Amazon'}: ${s.listingStatus}`
                            : (s.marketplace === 'backmarket' ? 'Status unknown — sync Back Market to fetch' : 'Status unknown — refresh price to fetch')}
                        >
                          <span className={clsx(
                            'inline-block h-2 w-2 rounded-full',
                            s.listingStatus === 'Active' ? 'bg-green-500'
                              : s.listingStatus == null ? 'bg-gray-300'
                              : 'bg-red-500',
                          )} />
                          <span className={clsx(
                            'text-[10px] font-medium',
                            s.listingStatus === 'Active' ? 'text-green-700'
                              : s.listingStatus == null ? 'text-gray-400'
                              : 'text-red-600',
                          )}>
                            {s.listingStatus ?? '—'}
                          </span>
                        </span>
                      )}
                      </div>
                    </td>
                    {/* Buy Box / BackBox */}
                    <td className="px-3 py-2 text-right align-top whitespace-nowrap">
                      {s.marketplace === 'amazon' ? (
                        s.buyBoxPrice != null ? (
                          <span className="text-xs">
                            <span className={clsx('font-medium', s.buyBoxSeller === 'You' ? 'text-green-700' : 'text-gray-800')}>${Number(s.buyBoxPrice).toFixed(2)}</span>
                            {s.buyBoxSeller && <span className={clsx('ml-1', s.buyBoxSeller === 'You' ? 'text-green-600' : 'text-gray-400')}>{s.buyBoxSeller}</span>}
                            {s.buyBoxIsPrime && (
                              <span className="ml-1 align-middle px-1 py-0.5 rounded text-[9px] font-bold bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300" title="Buy Box winner is a Prime offer">prime</span>
                            )}
                            {s.buyBoxFulfillment && (
                              <span className={clsx('ml-1 align-middle px-1 py-0.5 rounded text-[9px] font-semibold',
                                s.buyBoxFulfillment === 'FBA' ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300' : 'bg-gray-200 text-gray-600 dark:bg-gray-700 dark:text-gray-300')}
                                title={`Buy Box winner fulfillment: ${s.buyBoxFulfillment}`}>{s.buyBoxFulfillment}</span>
                            )}
                          </span>
                        ) : <span className="text-gray-300 text-xs">—</span>
                      ) : s.marketplace === 'backmarket' ? (
                        s.backboxPrice != null ? (
                          <div className="text-xs">
                            <span className={clsx('font-medium', s.backboxWon ? 'text-green-700' : 'text-gray-800')}>${Number(s.backboxPrice).toFixed(2)}</span>
                            {s.backboxWon && <span className="ml-1 text-green-600" title="You hold the BackBox">✓</span>}
                            {!s.backboxWon && s.backboxPriceToWin != null && (
                              <div className="text-[11px] text-amber-700" title="Back Market price_to_win: price this listing needs to take the BackBox">
                                to win <span className="font-mono font-semibold">${Number(s.backboxPriceToWin).toFixed(2)}</span>
                              </div>
                            )}
                          </div>
                        ) : <span className="text-gray-300 text-xs">—</span>
                      ) : <span className="text-gray-300 text-xs">—</span>}
                    </td>
                    {/* Margin: calc template · avg cost · target margin · margin @ price */}
                    <td className="align-top">
                      <div className="flex flex-col gap-1 min-w-[172px]">
                        {(s.marketplace === 'amazon' || s.marketplace === 'backmarket') && (
                          <select
                            value={s.calculationTemplateId ?? ''}
                            onChange={(e) => handleSetTemplate(s.id, e.target.value || null)}
                            title="Assign a calculation template (enables Target Margin)"
                            className="w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-[11px] text-gray-700 focus:outline-none focus:ring-1 focus:ring-amazon-blue"
                          >
                            <option value="">— template —</option>
                            {calcTemplates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                          </select>
                        )}
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">Avg</span>
                          {(() => {
                            const b = qtyMap[s.id]
                            if (!b || b.avgUnitCost == null || (b.readyForSale ?? 0) <= 0) return <span className="text-xs text-gray-300">—</span>
                            const cost = b.avgUnitCost + (b.avgCostCode ?? 0)
                            return <span className="font-mono text-xs text-gray-700" title={`Unit $${b.avgUnitCost.toFixed(2)} + cost code $${(b.avgCostCode ?? 0).toFixed(2)}`}>${cost.toFixed(2)}</span>
                          })()}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">Target</span>
                          {s.marketplace !== 'amazon' && s.marketplace !== 'backmarket' ? (
                            <span className="text-xs text-gray-300">—</span>
                          ) : (
                            <TargetMarginCell
                              row={s}
                              template={templateById(s.calculationTemplateId)}
                              breakdown={qtyMap[s.id]}
                              onSetMargin={handleSetTargetMargin}
                              onApply={setMarginConfirm}
                            />
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">@Price</span>
                          {(() => {
                            const b = qtyMap[s.id]
                            const fees = resolveFees(templateById(s.calculationTemplateId), s.product.defaultPackagePresetId)
                            const price = s.price != null ? parseFloat(s.price) : null
                            if (!fees || !b || b.avgUnitCost == null || price == null || (b.readyForSale ?? 0) <= 0) return <span className="text-xs text-gray-300">—</span>
                            const m = marginAtPrice(price, b.avgUnitCost, b.avgCostCode ?? 0, fees)
                            if (m == null) return <span className="text-xs text-gray-300">—</span>
                            return (
                              <button
                                type="button"
                                onClick={() => setMarginDetail({ row: s, price, avgUnitCost: b.avgUnitCost!, avgCostCode: b.avgCostCode ?? 0, fees, readyForSale: b.readyForSale ?? 0, templateName: templateById(s.calculationTemplateId)?.name ?? null })}
                                className={clsx('font-mono text-xs hover:underline', m < 0 ? 'text-red-600' : m < 10 ? 'text-amber-600' : 'text-emerald-700')}
                                title={`Net margin at current price $${price.toFixed(2)} — click for full breakdown`}
                              >
                                {m.toFixed(1)}%
                              </button>
                            )
                          })()}
                        </div>
                      </div>
                    </td>
                    {/* Strategy: shipping template · see-saw · last-unit lean · simul-list */}
                    <td className="align-top">
                      <div className="flex flex-col gap-1 min-w-[160px]">
                        {isTemplateRow(s) && (
                          <select
                            value={s.shippingTemplate ?? ''}
                            disabled={changingTemplate}
                            onChange={(e) => { const v = e.target.value; if (v && v !== s.shippingTemplate) changeTemplates([s.sellerSku], v, accountIdFor(s)) }}
                            title={s.shippingTemplate ?? 'No template set'}
                            className="w-full rounded border border-gray-300 bg-white px-1.5 py-1 text-[11px] text-gray-700 focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:opacity-50"
                          >
                            {!s.shippingTemplate && <option value="">— shipping template —</option>}
                            {s.shippingTemplate && !shippingTemplates.includes(s.shippingTemplate) && (
                              <option value={s.shippingTemplate}>{s.shippingTemplate}</option>
                            )}
                            {shippingTemplates.map(t => <option key={t} value={t}>{t}</option>)}
                          </select>
                        )}
                        {showStrategyToggles(s) ? (
                          <>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide">See-Saw</span>
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={s.seeSaw}
                                  onClick={() => handleSetSeeSaw(s.id, !s.seeSaw)}
                                  title={s.seeSaw
                                    ? 'On — the last unit alternates between marketplaces every 12h'
                                    : 'Off — click to alternate the last unit between marketplaces'}
                                  className={clsx(
                                    'relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 focus:ring-offset-1',
                                    s.seeSaw ? 'bg-purple-500' : 'bg-gray-200 hover:bg-gray-300',
                                  )}
                                >
                                  <span className={clsx(
                                    'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
                                    s.seeSaw ? 'translate-x-4' : 'translate-x-0.5',
                                  )} />
                                </button>
                                {s.seeSaw && s.seeSawActive && (
                                  <span className="inline-flex items-center rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-semibold text-purple-700" title="Currently the active side — this marketplace holds the last unit right now">LIVE</span>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide">Last-Unit</span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={s.isDefaultSku}
                                onClick={() => handleSetDefaultSku(s.id, !s.isDefaultSku)}
                                title={s.isDefaultSku
                                  ? `On — last unit leans to this ${s.marketplace === 'backmarket' ? 'Back Market' : s.marketplace} SKU`
                                  : 'Off — click to lean the last unit to this SKU'}
                                className={clsx(
                                  'relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-amazon-blue focus:ring-offset-1',
                                  s.isDefaultSku ? 'bg-amazon-blue' : 'bg-gray-200 hover:bg-gray-300',
                                )}
                              >
                                <span className={clsx(
                                  'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
                                  s.isDefaultSku ? 'translate-x-4' : 'translate-x-0.5',
                                )} />
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide">Simul</span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={s.simulList}
                                onClick={() => handleSetSimulList(s.id, !s.simulList)}
                                title={s.simulList
                                  ? 'On — the last unit is listed on all marketplaces at once'
                                  : 'Off — click to list the last unit on all marketplaces at once'}
                                className={clsx(
                                  'relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-1',
                                  s.simulList ? 'bg-teal-500' : 'bg-gray-200 hover:bg-gray-300',
                                )}
                              >
                                <span className={clsx(
                                  'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
                                  s.simulList ? 'translate-x-4' : 'translate-x-0.5',
                                )} />
                              </button>
                            </div>
                          </>
                        ) : !isTemplateRow(s) ? (
                          <span className="text-xs text-gray-300">—</span>
                        ) : null}
                      </div>
                    </td>
                    {/* Qty: FBA → Amazon inventory (available/FC-transfer/reserved); else sync·max·RFS·push */}
                    <td className="align-top">
                      <div className="flex flex-col gap-1 min-w-[128px]">
                        {isFba(s) ? (
                          <>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide" title="FBA fulfillable (available) quantity from Amazon">Avail</span>
                              <span className="font-mono text-xs text-gray-700">{s.fbaAvailableQty ?? <span className="text-gray-300">—</span>}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide" title="Units in transfer between Amazon fulfillment centers (pending transshipment)">FC Xfer</span>
                              <span className="font-mono text-xs text-gray-700">{s.fbaTransferQty ?? <span className="text-gray-300">—</span>}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide" title="Total reserved by Amazon (customer orders, FC transfers, FC processing)">Rsvd</span>
                              <span className="font-mono text-xs text-gray-700">{s.fbaReservedQty ?? <span className="text-gray-300">—</span>}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[10px]">
                              <span className="text-gray-400 uppercase tracking-wide" title="Units inbound to Amazon from our shipments (working + shipped). Excludes FC 'receiving', which also counts customer returns.">Inbound</span>
                              <span className="font-mono text-xs text-gray-700">{s.fbaInboundQty ?? <span className="text-gray-300">—</span>}</span>
                            </div>
                            {(() => {
                              // Total = Avail + FC Xfer + Rsvd + Inbound. Show "—" only when
                              // every component is null (nothing synced yet); otherwise treat null parts as 0.
                              const parts = [s.fbaAvailableQty, s.fbaTransferQty, s.fbaReservedQty, s.fbaInboundQty]
                              const total = parts.some(p => p != null) ? parts.reduce((sum: number, p) => sum + (p ?? 0), 0) : null
                              return (
                                <div className="flex items-center justify-between gap-2 text-[10px] border-t border-gray-200 mt-0.5 pt-0.5">
                                  <span className="text-gray-500 font-semibold uppercase tracking-wide" title="Total = Available + FC Transfer + Reserved + Inbound">Total</span>
                                  <span className="font-mono text-xs font-semibold text-gray-900">{total ?? <span className="text-gray-300">—</span>}</span>
                                </div>
                              )
                            })()}
                          </>
                        ) : (
                        <>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">Sync</span>
                          {isFba(s) ? (
                            <span className="text-[10px] text-gray-400" title="FBA inventory is managed by Amazon">N/A</span>
                          ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleSyncQty(s.id, s.syncQty)}
                            disabled={togglingIds.has(s.id)}
                            className={clsx(
                              'relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-amazon-blue focus:ring-offset-1 disabled:opacity-50',
                              s.syncQty ? 'bg-green-500' : 'bg-gray-300',
                            )}
                          >
                            <span
                              className={clsx(
                                'inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
                                s.syncQty ? 'translate-x-[18px]' : 'translate-x-[3px]',
                              )}
                            />
                          </button>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">Max</span>
                          {isFba(s) ? (
                            <span className="text-[10px] text-gray-400">—</span>
                          ) : (
                          <input
                            type="number"
                            min={0}
                            placeholder="—"
                            disabled={!s.syncQty}
                            defaultValue={s.maxQty ?? ''}
                            key={`${s.id}-${s.maxQty}`}
                            onBlur={(e) => saveMaxQty(s, e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            className={clsx(
                              'w-16 text-center font-mono text-xs rounded border px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-blue-400',
                              s.syncQty ? 'border-gray-300 bg-white text-gray-900' : 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed',
                            )}
                          />
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide" title="Ready-for-sale finished-goods on-hand">RFS</span>
                          {qtyMap[s.id] ? (
                            <span className="font-mono text-xs text-gray-700">{qtyMap[s.id].readyForSale}</span>
                          ) : (
                            <span className="text-[10px] text-gray-400">—</span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="text-gray-400 uppercase tracking-wide">Push</span>
                          {isFba(s) ? (
                            <span className="text-[10px] text-gray-400">—</span>
                          ) : s.suspended ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-red-600"><Ban size={10} /> 0 · Suspended</span>
                          ) : s.syncQty && qtyMap[s.id] ? (
                            <div className="inline-flex items-center gap-1.5">
                              <QtyBadge breakdown={qtyMap[s.id]} />
                              {qtyMap[s.id].groupSize > 1 && (
                                <span className="text-[10px] text-purple-500 font-medium whitespace-nowrap">
                                  {`${groupPosMap.get(s.id) ?? 1}/${qtyMap[s.id].groupSize}`}
                                </span>
                              )}
                              {qtyMap[s.id].groupSize > 1 && (
                                <button
                                  type="button"
                                  title={s.isDefaultSku ? 'Default SKU (receives buffer qty)' : 'Set as default SKU'}
                                  onClick={() => handleSetDefaultSku(s.id, !s.isDefaultSku)}
                                  className={clsx(
                                    'text-[12px] transition-colors',
                                    s.isDefaultSku ? 'text-yellow-500' : 'text-gray-300 hover:text-yellow-400 opacity-0 group-hover:opacity-100',
                                  )}
                                >
                                  ★
                                </button>
                              )}
                            </div>
                          ) : (
                            <span className="text-xs text-gray-300">—</span>
                          )}
                        </div>
                        </>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-0.5">
                        {(s.marketplace === 'amazon' || s.marketplace === 'backmarket') && (
                          <button
                            type="button"
                            onClick={() => handleToggleSuspend(s.id, s.suspended)}
                            disabled={togglingIds.has(s.id)}
                            title={s.suspended ? 'Listing suspended — pushing 0 qty. Click to resume.' : 'Suspend listing — force-push 0 qty regardless of stock'}
                            className={clsx('p-1.5 rounded border transition-colors disabled:opacity-50',
                              s.suspended
                                ? 'text-red-600 bg-red-50 border-red-200 hover:bg-red-100'
                                : 'text-gray-400 border-gray-200 hover:text-red-600 hover:border-red-300 hover:bg-red-50')}
                          >
                            <Ban size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDelete(s.id)}
                          disabled={deletingId === s.id}
                          className="p-1.5 rounded text-gray-300 hover:text-red-500 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-opacity disabled:opacity-60"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredSkus.length > MAIN_PAGE_SIZE && (
            <div className="flex items-center justify-between px-1 py-2 text-xs text-gray-500">
              <span>
                {(mainPage - 1) * MAIN_PAGE_SIZE + 1}–{Math.min(mainPage * MAIN_PAGE_SIZE, filteredSkus.length)} of {filteredSkus.length} SKUs
              </span>
              <div className="flex items-center gap-1">
                <button onClick={() => setMainPage(1)} disabled={mainPage === 1}
                  className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50">« First</button>
                <button onClick={() => setMainPage(p => Math.max(1, p - 1))} disabled={mainPage === 1}
                  className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50">‹ Prev</button>
                <span className="px-2">Page {mainPage} of {mainTotalPages}</span>
                <button onClick={() => setMainPage(p => Math.min(mainTotalPages, p + 1))} disabled={mainPage === mainTotalPages}
                  className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Next ›</button>
                <button onClick={() => setMainPage(mainTotalPages)} disabled={mainPage === mainTotalPages}
                  className="px-2 py-1 rounded border border-gray-200 disabled:opacity-40 hover:bg-gray-50">Last »</button>
              </div>
            </div>
          )}
          </>
        )
      ) : (
        /* ─── Synced Listings View ─── */
        (unmappedListings.length === 0 && mappedListings.length === 0) ? (
          <div className="py-20 text-center">
            <RefreshCw size={36} className="mx-auto text-gray-200 mb-3" />
            <p className="text-sm font-medium text-gray-400">
              {filterText ? 'No listings match your filter' : 'No synced listings yet'}
            </p>
            {!filterText && (
              <p className="mt-2 text-xs text-gray-400">
                Use the Sync buttons above to pull listings from Amazon or Back Market.
              </p>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200">
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Seller SKU</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Title / Product</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Marketplace</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Fulfillment</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Account ID</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide" colSpan={2}>Mapping</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pagedSyncedListings.map(l =>
                    !l.mskuId ? (
                      <InlineMappingRow
                        key={l.id}
                        listing={l}
                        onMapped={loadAll}
                        onError={setErr}
                      />
                    ) : (
                      <tr key={l.id} className="hover:bg-gray-50 group">
                        <td className="px-3 py-2 font-mono text-xs font-medium text-gray-900">{l.sellerSku}</td>
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-green-100 text-green-700">
                            Mapped
                          </span>
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-600">
                          <span className="font-mono text-gray-700">{l.msku?.product.sku}</span>
                          {l.msku?.grade && <span className="ml-1.5 text-gray-400">({l.msku.grade.grade})</span>}
                          <span className="ml-2 text-gray-400 truncate">{l.msku?.product.description}</span>
                        </td>
                        <td className="px-3 py-2">
                          <span className={clsx(
                            'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize',
                            l.marketplace === 'amazon' && 'bg-orange-100 text-orange-700',
                            l.marketplace === 'backmarket' && 'bg-green-100 text-green-700',
                          )}>
                            {l.marketplace === 'backmarket' ? 'Back Market' : l.marketplace}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <FulfillmentBadge channel={l.fulfillmentChannel} />
                        </td>
                        <td className="px-3 py-2 font-mono text-xs text-gray-500">{l.accountId ?? '—'}</td>
                        <td className="px-3 py-2" colSpan={2}>
                          <button
                            type="button"
                            onClick={() => {
                              if (l.msku) handleDelete(l.msku.id)
                            }}
                            disabled={!l.msku || deletingId === l.msku?.id}
                            className="p-1.5 rounded text-gray-300 hover:text-red-500 hover:bg-red-50 opacity-0 group-hover:opacity-100 transition-opacity disabled:opacity-60"
                            title="Unlink mapping"
                          >
                            <Unlink size={13} />
                          </button>
                        </td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {syncTotalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <span className="text-xs text-gray-500">
                  {syncPageStart + 1}–{Math.min(syncPageEnd, allSyncedListings.length)} of {allSyncedListings.length} listings
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSyncPage(1)}
                    disabled={syncPage === 1}
                    className="h-8 px-2 rounded border border-gray-300 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    First
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncPage(p => Math.max(1, p - 1))}
                    disabled={syncPage === 1}
                    className="h-8 px-2 rounded border border-gray-300 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Prev
                  </button>
                  <span className="px-3 text-xs text-gray-700">
                    Page {syncPage} of {syncTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSyncPage(p => Math.min(syncTotalPages, p + 1))}
                    disabled={syncPage === syncTotalPages}
                    className="h-8 px-2 rounded border border-gray-300 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Next
                  </button>
                  <button
                    type="button"
                    onClick={() => setSyncPage(syncTotalPages)}
                    disabled={syncPage === syncTotalPages}
                    className="h-8 px-2 rounded border border-gray-300 text-xs text-gray-600 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Last
                  </button>
                </div>
              </div>
            )}
          </>
        )
      )}
    </div>
  )
}
