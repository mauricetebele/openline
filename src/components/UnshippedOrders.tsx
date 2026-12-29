'use client'
import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react'
import {
  Search, RefreshCcw, Package, X, AlertCircle, ChevronLeft, ChevronRight,
  Download, Link2, CheckCircle2, Truck, Settings, FlaskConical, ClipboardCheck,
  MapPin, Printer, RotateCcw, Hash, XCircle, ExternalLink, Phone, FileText, Eye,
  AlertTriangle, Pencil, Tag, History, ChevronDown, ChevronUp, Ban, ShieldCheck, ScanLine, Clock, GripVertical,
  Loader2, Scale, Leaf, Plus, Upload, Trash2, Layers, MoreHorizontal, Zap, MessageSquare,
} from 'lucide-react'
import { detectCarrier, trackingUrl } from '@/lib/tracking-utils'
import { clsx } from 'clsx'
import NoriControlPanel from '@/components/NoriControlPanel'
import { toast } from 'sonner'
import GradeBadge from '@/components/GradeBadge'
import { AmazonAccountDTO } from '@/types'
import { generateOrderInvoicePDF } from '@/lib/generate-order-invoice'
import { confirmReprint } from '@/lib/confirm-reprint'
import PickListModal from '@/components/PickListModal'
import ShipByItemModal from '@/components/ShipByItemModal'
import WholesaleShippingLabelModal from '@/components/WholesaleShippingLabelModal'
import SickwCheckButton from '@/components/SickwCheckButton'
import OrderCsThread from '@/components/OrderCsThread'
import CsBetaNewOutboundModal from '@/components/CsBetaNewOutboundModal'
import { AutoProcessBatchSummary, AutoProcessRunCard, AutoProcessedBadge } from '@/components/AutoProcessBatchSummary'
import type { AutoProcessRunBrief } from '@/lib/auto-process/run-types'
import { canHaveUploadedLabels } from '@/lib/labels/eligibility'
import { useAuth } from '@/context/AuthContext'
import { AutoProcessSettingsModal, useAutoProcessStatus } from '@/components/AutoProcessPanel'
import { AutoProcessActivityStatus } from '@/components/AutoProcessActivity'

// ─── Scanner confirmation tone (Web Audio API) ──────────────────────────────
let _audioCtx: AudioContext | null = null
function playTone(success: boolean) {
  try {
    if (!_audioCtx) _audioCtx = new AudioContext()
    const ctx = _audioCtx
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    if (success) {
      // Two-tone ascending chime
      osc.type = 'sine'
      osc.frequency.setValueAtTime(880, ctx.currentTime)        // A5
      osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.1) // D6
      gain.gain.setValueAtTime(0.18, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25)
      osc.start(ctx.currentTime)
      osc.stop(ctx.currentTime + 0.25)
    } else {
      // Harsh descending buzz for failure
      osc.type = 'square'
      osc.frequency.setValueAtTime(400, ctx.currentTime)
      osc.frequency.setValueAtTime(200, ctx.currentTime + 0.15)
      gain.gain.setValueAtTime(0.2, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4)
      osc.start(ctx.currentTime)
      osc.stop(ctx.currentTime + 0.4)
    }
  } catch { /* AudioContext not available */ }
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ActiveTab = 'pending' | 'unshipped' | 'awaiting' | 'shipped' | 'cancelled' | 'batches'

interface OrderItem {
  id: string; orderItemId: string; asin: string | null; sellerSku: string | null
  title: string | null; quantityOrdered: number; quantityShipped: number
  itemPrice: string | null; itemTax: string | null; shippingPrice: string | null
  imageUrl?: string | null
  isSerializable?: boolean
  isTransparency?: boolean
  transparencyCodes?: string[]
  bmSerials?: string[]
  gradeId?: string | null
  internalSku?: string | null
  mappedGradeName?: string | null
}

interface OrderLabelSummary {
  trackingNumber: string; labelFormat: string; carrier: string | null
  serviceCode: string | null; shipmentCost: string | null
  createdAt: string; isTest: boolean; ssShipmentId: string | null
}

interface Order {
  id: string; olmNumber: number | null; amazonOrderId: string; orderStatus: string; workflowStatus: string
  purchaseDate: string; lastUpdateDate: string; lastSyncedAt: string; processedAt: string | null
  orderTotal: string | null; currency: string | null; isPrime: boolean
  fulfillmentChannel: string | null; shipmentServiceLevel: string | null; numberOfItemsUnshipped: number
  shipToName: string | null; shipToAddress1: string | null; shipToAddress2: string | null
  shipToCity: string | null; shipToState: string | null; shipToPostal: string | null
  shipToCountry: string | null; shipToPhone: string | null
  customerOrderCount?: number | null
  items: OrderItem[]
  label?: OrderLabelSummary | null
  serialAssignments?: { id: string; orderItemId: string; inventorySerial: { serialNumber: string } }[]
  isBuyerRequestedCancel: boolean
  buyerCancelReason: string | null
  latestShipDate: string | null
  latestDeliveryDate: string | null
  presetRateAmount: string | null
  presetRateCarrier: string | null
  presetRateService: string | null
  presetRateId: string | null
  presetRateError: string | null
  presetRateCheckedAt: string | null
  presetRateUpsCredentialId: string | null
  presetShipDate: string | null
  appliedPresetId: string | null
  appliedPackagePresetId: string | null
  appliedPackagePreset: { id: string; name: string } | null
  ssOrderId: number | null
  requiresTransparency?: boolean
  // Source: amazon, backmarket, or wholesale
  orderSource?: 'amazon' | 'backmarket' | 'wholesale'
  isReplacement?: boolean | null
  wholesaleOrderNumber?: string | null
  wholesaleCustomerName?: string | null
  customerPo?: string | null
  shipCarrier?: string | null
  shipTracking?: string | null
  shippedAt?: string | null
  actualShippingCost?: number | null
  hasShippingLabel?: boolean
  weightDimsRequested?: boolean
  weightDimsText?: string | null
  weightDimsRequestedAt?: string | null
  weightDimsEnteredAt?: string | null
  pleaseSerialize?: boolean
  pleaseSerializeAt?: string | null
  // Auto Process outcome: 'AUTO_PROCESSED' (lightning bolt) | 'SKIPPED' (+ reason)
  autoProcessStatus?: string | null
  autoProcessedAt?: string | null
  autoProcessSkipReason?: string | null
  _count?: { labelUploads?: number }
}

// BackMarket "mystery"/quality-control orders ship to their audit facility at
// 41 Union Square West, Floor 2, New York NY 10003 (the buyer name varies).
// Flag any order to that address so it gets white-glove handling.
function isMysteryOrder(o: { shipToAddress1?: string | null; shipToPostal?: string | null }): boolean {
  const addr = (o.shipToAddress1 ?? '').toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim()
  const zip = (o.shipToPostal ?? '').trim()
  return addr.includes('41 union square') && zip.startsWith('10003')
}

interface Pagination { page: number; pageSize: number; total: number; totalPages: number }

interface SyncJob {
  id: string; source: string; status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  totalFound: number; totalSynced: number; errorMessage: string | null
  startedAt: string
}

interface SSAccount { id: string; name: string; isActive: boolean; createdAt: string }

interface PackageDimensions { length: number; width: number; height: number; unit: 'inches' | 'centimeters' }
interface Weight { value: number; unit: 'ounces' | 'grams' | 'pounds' | 'kilograms' }

// ─── Inventory types ──────────────────────────────────────────────────────────

interface InventoryLocation {
  locationId: string; locationName: string; warehouseName: string; qty: number
  gradeId: string | null; gradeName: string | null; isFinishedGoods: boolean
}
interface OrderItemInventory {
  orderItemId: string; sellerSku: string | null; title: string | null
  quantityOrdered: number; productId: string | null; productDescription: string | null
  totalQtyAvailable: number
  gradeId: string | null; gradeName: string | null
  locations: InventoryLocation[]
}
interface OrderInventoryData { orderId: string; items: OrderItemInventory[] }

// ─── Verification types ───────────────────────────────────────────────────────

interface VerificationItem {
  orderItemId: string; sellerSku: string | null; title: string | null
  quantityOrdered: number; isSerializable: boolean; assignedSerials: string[]
  gradeId: string | null; gradeName: string | null
  internalSku?: string | null; mappedGradeName?: string | null
}
interface VerificationStatus {
  orderId: string; amazonOrderId: string; trackingNumber: string | null
  hasLabel: boolean; items: VerificationItem[]
}

// ─── Small logo badges ────────────────────────────────────────────────────────

// ─── Sync Progress Bar ───────────────────────────────────────────────────────

const STRIPE_BG = 'repeating-linear-gradient(45deg,transparent,transparent 6px,rgba(255,255,255,0.2) 6px,rgba(255,255,255,0.2) 12px)'

const BAR_COLORS: Record<string, { running: string; done: string; error: string }> = {
  blue:   { running: 'bg-blue-500',  done: 'bg-green-500', error: 'bg-red-500' },
  teal:   { running: 'bg-teal-500',  done: 'bg-green-500', error: 'bg-red-500' },
  purple: { running: 'bg-purple-500', done: 'bg-green-500', error: 'bg-red-500' },
}

function SyncProgressRow({ label, job, color, indeterminateText, completedText }: {
  label: string
  job: SyncJob | null
  color: 'blue' | 'teal' | 'purple'
  indeterminateText?: string
  completedText?: string
}) {
  const colors = BAR_COLORS[color]
  const isRunning   = job?.status === 'RUNNING' || job?.status === 'PENDING'
  const isCompleted = job?.status === 'COMPLETED' || (!job && completedText)
  const isError     = job?.status === 'FAILED'
  const indeterminate = !job || (job.status === 'PENDING') || (job.status === 'RUNNING' && job.totalFound === 0)

  const pct = !indeterminate && job && job.totalFound > 0
    ? Math.min(100, Math.round((job.totalSynced / job.totalFound) * 100))
    : 0
  const widthPct = indeterminate ? 100 : pct

  const barColor = isError ? colors.error : isCompleted ? colors.done : colors.running

  let rightText = ''
  if (completedText) {
    rightText = completedText
  } else if (indeterminateText) {
    rightText = indeterminateText
  } else if (isError) {
    rightText = job?.errorMessage ?? 'Failed'
  } else if (job?.status === 'PENDING') {
    rightText = 'Starting sync…'
  } else if (indeterminate) {
    rightText = 'Fetching orders…'
  } else if (isCompleted && job) {
    rightText = `${job.totalSynced} synced`
  } else if (job) {
    rightText = `${job.totalSynced} / ${job.totalFound} (${pct}%)`
  }

  return (
    <div className="flex items-center gap-2">
      <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider w-12 shrink-0 text-right">{label}</span>
      <div className="flex-1 h-5 bg-gray-200 rounded-full overflow-hidden relative">
        <div
          className={clsx('h-full rounded-full transition-all duration-700', barColor)}
          style={{
            width: `${widthPct}%`,
            ...(isRunning || indeterminateText ? {
              backgroundImage: STRIPE_BG,
              backgroundSize: '1rem 1rem',
              animation: 'sync-stripe 0.6s linear infinite',
            } : {}),
          }}
        />
      </div>
      <span className={clsx('text-[10px] font-medium shrink-0 min-w-[100px] text-right',
        isError ? 'text-red-600' : isCompleted ? 'text-green-600' : 'text-gray-500'
      )}>
        {rightText}
      </span>
    </div>
  )
}

function PrimeBadge() {
  return (
    <span className="inline-flex items-center text-[7px] font-black italic tracking-wider bg-[#00A8E0] text-white px-1 py-px rounded" title="Amazon Prime">
      prime
    </span>
  )
}

function BackMarketIcon({ size = 16, className = '' }: { size?: number; className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0.72 182 166.32" className={className}>
      <path d="M167.45.72H14.55C6.51.72 0 7.21 0 15.23v136.58c0 8.02 6.51 14.51 14.55 14.51h152.9c8.03 0 14.55-6.5 14.55-14.51V15.23C182 7.22 175.49.72 167.45.72ZM99.14 133.69H69.13c-.96 0-1.87-.38-2.55-1.06L18.54 84.59c-.59-.59-.59-1.55 0-2.15L66.58 34.4c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56L52.25 82.44c-.59.59-.59 1.55 0 2.15l47.54 47.54c.58.58.17 1.56-.65 1.56Zm16.04-49.1 47.54 47.54c.58.58.17 1.56-.65 1.56h-30.01c-.96 0-1.87-.38-2.55-1.06L81.47 84.58c-.59-.59-.59-1.55 0-2.15l48.04-48.04c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56l-47.54 47.54c-.59.59-.59 1.55 0 2.15Z" fill="currentColor"/>
    </svg>
  )
}

/**
 * Unified marketplace chip for a grid row — one quiet, consistent rounded badge
 * per source with the brand glyph on a soft gradient. Smoother and more refined
 * than the old inline wordmark/logo.
 */
function MarketplaceChip({ source }: { source?: string }) {
  const base = 'inline-flex items-center justify-center shrink-0 rounded-md shadow-sm select-none h-5'
  if (source === 'wholesale') {
    return (
      <span className={clsx(base, 'w-5 bg-emerald-50 ring-1 ring-emerald-200')} title="Wholesale order">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logos/olm-icon.svg" alt="OLM" className="w-3.5 h-3.5" />
      </span>
    )
  }
  if (source === 'backmarket') {
    return (
      <span className={clsx(base, 'w-5 bg-gradient-to-br from-[#123a6b] to-[#0a1f3d] ring-1 ring-white/10')} title="Back Market order">
        <BackMarketIcon size={12} className="text-[#17e3b4]" />
      </span>
    )
  }
  if (source === 'ebay') {
    return (
      <span className={clsx(base, 'w-[26px] bg-white ring-1 ring-gray-200')} title="eBay order" aria-label="eBay">
        <span className="font-extrabold italic text-[9px] leading-none tracking-tight">
          <span className="text-[#e53238]">e</span><span className="text-[#0064d2]">b</span><span className="text-[#f5af02]">a</span><span className="text-[#86b817]">y</span>
        </span>
      </span>
    )
  }
  // Amazon — dark chip with the orange smile arrow (no cramped wordmark).
  return (
    <span className={clsx(base, 'w-[26px] bg-gradient-to-br from-[#2b3a4e] to-[#232F3E] ring-1 ring-white/10')} title="Amazon order" aria-label="Amazon">
      <svg width="15" height="7" viewBox="0 0 22 7" fill="none" aria-hidden>
        <path d="M1 3.4C6 6.9 16 6.9 21 3.4" stroke="#FF9900" strokeWidth="2.3" strokeLinecap="round" fill="none" />
        <path d="M17.6 1.9L21 3.4L17.6 5" stroke="#FF9900" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </svg>
    </span>
  )
}

/**
 * A faint, right-anchored marketplace glyph washed across the whole row — a quiet
 * brand watermark (Amazon smile / Back Market brackets / OLM swoosh) that reads in
 * both light and dark themes without hurting legibility.
 */
function rowWatermarkStyle(source?: string): React.CSSProperties {
  const url = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
  let image: string | null = null
  if (source === 'backmarket') {
    image = url(`<svg xmlns='http://www.w3.org/2000/svg' width='120' height='120' viewBox='0 0.72 182 166.32'><path d='M167.45.72H14.55C6.51.72 0 7.21 0 15.23v136.58c0 8.02 6.51 14.51 14.55 14.51h152.9c8.03 0 14.55-6.5 14.55-14.51V15.23C182 7.22 175.49.72 167.45.72ZM99.14 133.69H69.13c-.96 0-1.87-.38-2.55-1.06L18.54 84.59c-.59-.59-.59-1.55 0-2.15L66.58 34.4c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56L52.25 82.44c-.59.59-.59 1.55 0 2.15l47.54 47.54c.58.58.17 1.56-.65 1.56Zm16.04-49.1 47.54 47.54c.58.58.17 1.56-.65 1.56h-30.01c-.96 0-1.87-.38-2.55-1.06L81.47 84.58c-.59-.59-.59-1.55 0-2.15l48.04-48.04c.68-.68 1.59-1.06 2.55-1.06h30.01c.82 0 1.23.99.65 1.56l-47.54 47.54c-.59.59-.59 1.55 0 2.15Z' fill='#16c79a' fill-opacity='0.12'/></svg>`)
  } else if (source === 'wholesale') {
    image = url(`<svg xmlns='http://www.w3.org/2000/svg' width='140' height='90' viewBox='0 0 60 40'><path d='M10 28 C20 34 38 6 50 12' stroke='#10b981' stroke-opacity='0.16' stroke-width='3' fill='none' stroke-linecap='round'/><circle cx='9' cy='27.5' r='4' stroke='#10b981' stroke-opacity='0.16' stroke-width='2' fill='none'/><circle cx='50.5' cy='12' r='4' stroke='#10b981' stroke-opacity='0.16' stroke-width='2' fill='none'/></svg>`)
  } else if (source === 'amazon') {
    image = url(`<svg xmlns='http://www.w3.org/2000/svg' width='120' height='34'><path d='M6 12 C34 34 86 34 114 12' stroke='#FF9900' stroke-opacity='0.14' stroke-width='4' fill='none' stroke-linecap='round'/><path d='M104 5 L114 12 L104 19' stroke='#FF9900' stroke-opacity='0.14' stroke-width='3.2' fill='none' stroke-linecap='round' stroke-linejoin='round'/></svg>`)
  } else if (source === 'ebay') {
    image = url(`<svg xmlns='http://www.w3.org/2000/svg' width='120' height='40'><text x='2' y='31' font-family='Arial,Helvetica,sans-serif' font-weight='800' font-style='italic' font-size='30'><tspan fill='#e53238' fill-opacity='0.16'>e</tspan><tspan fill='#0064d2' fill-opacity='0.16'>b</tspan><tspan fill='#f5af02' fill-opacity='0.18'>a</tspan><tspan fill='#86b817' fill-opacity='0.16'>y</tspan></text></svg>`)
  }
  if (!image) return {}
  return { backgroundImage: image, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 14px center', backgroundSize: 'auto 58%' }
}

/** Compact filter dropdown: a pill trigger that opens a small popover of options. */
function FilterDropdown({ label, active, badge, children }: { label: string; active?: boolean; badge?: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open])
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)}
        className={clsx('flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-medium border transition-colors',
          active ? 'bg-amazon-blue text-white border-amazon-blue shadow-sm' : 'bg-slate-50 text-gray-600 border-slate-200 hover:border-slate-300 hover:text-gray-800')}>
        <span>{label}</span>
        {badge ? <span className={clsx('inline-flex items-center justify-center min-w-[15px] h-[15px] px-1 rounded-full text-[9px] font-bold', active ? 'bg-white/90 text-amazon-blue' : 'bg-amazon-blue text-white')}>{badge}</span> : null}
        <ChevronDown size={12} className={clsx('transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 left-0 min-w-[190px] rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg p-1.5">
          {children}
        </div>
      )}
    </div>
  )
}

// ─── localStorage helpers ─────────────────────────────────────────────────────

const PKG_KEY  = 'ss_package'
const WT_KEY   = 'ss_weight'
const CONF_KEY = 'ss_confirmation'
const TAB_KEY  = 'orders_active_tab'

function load<T>(key: string, fallback: T): T {
  try { const r = localStorage.getItem(key); return r ? JSON.parse(r) : fallback } catch { return fallback }
}

const DEFAULT_PKG: PackageDimensions = { length: 12, width: 10, height: 6, unit: 'inches' }
const DEFAULT_WT: Weight = { value: 16, unit: 'ounces' }

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function apiPost<T = unknown>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((json as { error?: string }).error ?? `${res.status}`)
  return json as T
}

function fmt(amount: string | null | undefined, currency?: string | null) {
  if (amount == null) return '—'
  const n = parseFloat(String(amount))
  if (isNaN(n)) return '—'
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency ?? 'USD', minimumFractionDigits: 2 }).format(n)
}

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function downloadLabelData(labelData: string, labelFormat: string, filename: string) {
  const bytes = Uint8Array.from(atob(labelData), c => c.charCodeAt(0))
  const mime  = labelFormat === 'zpl' ? 'application/octet-stream' : labelFormat === 'pdf' ? 'application/pdf' : 'image/png'
  const ext   = labelFormat === 'zpl' ? 'zpl' : labelFormat === 'pdf' ? 'pdf' : 'png'
  const blob  = new Blob([bytes], { type: mime })
  const url   = URL.createObjectURL(blob)
  const a     = document.createElement('a')
  a.href = url; a.download = `${filename}.${ext}`; a.click()
  URL.revokeObjectURL(url)
}

// ─── Process Order Modal ───────────────────────────────────────────────────────

interface ReservationSelection {
  orderItemId: string; productId: string; locationId: string; qtyReserved: number; gradeId?: string | null
}

function ProcessOrderModal({ order, onClose, onProcessed }: {
  order: Order; onClose: () => void; onProcessed: () => void
}) {
  const [inventoryData, setInventoryData] = useState<OrderInventoryData | null>(null)
  const [loading, setLoading]             = useState(true)
  const [loadErr, setLoadErr]             = useState<string | null>(null)
  const [selections, setSelections]       = useState<Record<string, ReservationSelection>>({})
  const [processing, setProcessing]       = useState(false)
  const [processErr, setProcessErr]       = useState<string | null>(null)

  useEffect(() => {
    setLoading(true); setLoadErr(null)
    fetch(`/api/orders/${order.id}/inventory`)
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((data: OrderInventoryData) => {
        setInventoryData(data)
        const initial: Record<string, ReservationSelection> = {}
        for (const item of data.items) {
          if (!item.productId || item.locations.length === 0) continue
          const best = item.locations.find(l => l.qty >= item.quantityOrdered) ?? item.locations[0]
          initial[item.orderItemId] = {
            orderItemId: item.orderItemId, productId: item.productId,
            locationId: best.locationId, qtyReserved: Math.min(item.quantityOrdered, best.qty),
            gradeId: item.gradeId ?? null,
          }
        }
        setSelections(initial)
      })
      .catch(e => setLoadErr(e instanceof Error ? e.message : 'Failed to load inventory'))
      .finally(() => setLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const allItemsHaveStock = inventoryData?.items.every(item =>
    !item.productId ? false : item.totalQtyAvailable >= item.quantityOrdered
  ) ?? false

  const allSelectionsValid = inventoryData?.items.every(item => {
    if (!item.productId) return false
    const sel = selections[item.orderItemId]
    if (!sel) return false
    const loc = item.locations.find(l => l.locationId === sel.locationId)
    return loc && sel.qtyReserved >= 1 && sel.qtyReserved <= loc.qty
  }) ?? false

  async function handleConfirm() {
    if (!allSelectionsValid) return
    setProcessing(true); setProcessErr(null)
    try {
      await apiPost(`/api/orders/${order.id}/process`, { reservations: Object.values(selections) })
      onProcessed()
    } catch (e) { setProcessErr(e instanceof Error ? e.message : 'Failed to process order') }
    finally { setProcessing(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <ClipboardCheck size={15} className="text-amazon-blue" /> Process Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.amazonOrderId}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
          {loading && <div className="flex items-center gap-2 text-sm text-gray-500 py-4"><RefreshCcw size={13} className="animate-spin" /> Loading inventory…</div>}
          {loadErr && <div className="flex items-start gap-2 p-3 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{loadErr}</div>}
          {!loading && inventoryData && inventoryData.items.map(item => {
            const sel        = selections[item.orderItemId]
            const hasProduct = !!item.productId
            const hasStock   = item.totalQtyAvailable >= item.quantityOrdered
            // Look up ASIN from the original order items
            const asin = order.items.find(oi => oi.id === item.orderItemId)?.asin ?? null
            const imgSrc = asin
              ? `/api/asin-image?asin=${asin}`
              : null
            return (
              <div key={item.orderItemId} className="rounded-lg border border-gray-200 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  {/* Product image */}
                  {imgSrc ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={imgSrc}
                      alt={item.sellerSku ?? 'Product'}
                      width={52}
                      height={52}
                      className="rounded border border-gray-200 object-contain bg-gray-50 shrink-0"
                      onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                    />
                  ) : (
                    <div className="w-[52px] h-[52px] rounded border border-gray-200 bg-gray-100 shrink-0 flex items-center justify-center">
                      <Package size={18} className="text-gray-300" />
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 pl-2.5 pr-2 py-0.5">
                        <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.sellerSku ?? '—'}</span>
                        {item.gradeName && (
                          <span className="inline-flex items-center rounded-full bg-indigo-100 text-indigo-700 px-1.5 py-0.5 text-[10px] font-bold leading-none">
                            {item.gradeName}
                          </span>
                        )}
                      </span>
                      {asin && <span className="text-[10px] text-gray-400 tracking-wide">{asin}</span>}
                    </div>
                    <p className="text-[11px] text-gray-400 truncate leading-snug">{item.title ?? '—'}</p>
                    <p className="text-xs text-gray-400 mt-0.5">Qty: <strong>{item.quantityOrdered}</strong></p>
                  </div>
                  {!hasProduct && <span className="inline-flex items-center gap-1 text-[10px] bg-gradient-to-r from-red-500 to-rose-500 text-white px-2 py-0.5 rounded font-semibold shrink-0 shadow-sm"><span className="h-1.5 w-1.5 rounded-full bg-white/70 animate-pulse shrink-0" />Out of Stock</span>}
                  {hasProduct && !hasStock && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-medium shrink-0">Out of stock</span>}
                  {hasProduct && hasStock && <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-medium shrink-0">{item.totalQtyAvailable} available</span>}
                </div>
                {hasProduct && item.locations.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-600 flex items-center gap-1"><MapPin size={10} /> Location</label>
                    <select value={sel?.locationId ?? ''} onChange={e => {
                      const loc = item.locations.find(l => l.locationId === e.target.value)
                      if (!loc || !item.productId) return
                      setSelections(prev => ({
                        ...prev,
                        [item.orderItemId]: {
                          orderItemId: item.orderItemId, productId: item.productId!,
                          locationId: loc.locationId, qtyReserved: Math.min(prev[item.orderItemId]?.qtyReserved ?? item.quantityOrdered, loc.qty),
                          gradeId: item.gradeId ?? null,
                        },
                      }))
                    }} className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue">
                      {item.locations.map(loc => (
                        <option key={loc.locationId} value={loc.locationId}>
                          {loc.warehouseName} › {loc.locationName}
                          {loc.gradeName ? ` [${loc.gradeName}]` : ''} — {loc.qty} avail
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-2">
                      <label className="text-xs font-medium text-gray-600">Qty to reserve</label>
                      <input type="number" min={1} max={item.locations.find(l => l.locationId === sel?.locationId)?.qty ?? item.quantityOrdered} value={sel?.qtyReserved ?? item.quantityOrdered}
                        onChange={e => {
                          const v = Math.max(1, parseInt(e.target.value) || 1)
                          setSelections(prev => ({ ...prev, [item.orderItemId]: { ...prev[item.orderItemId], qtyReserved: v } }))
                        }}
                        className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                      <span className="text-xs text-gray-400">of {item.quantityOrdered}</span>
                    </div>
                  </div>
                )}
                {hasProduct && item.locations.length === 0 && <p className="text-xs text-gray-500 italic">No inventory found for this SKU.</p>}
              </div>
            )
          })}
        </div>
        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {processErr && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{processErr}</div>}
          {!allItemsHaveStock && !loading && <div className="flex items-start gap-2 p-2 rounded bg-amber-50 border border-amber-200 text-amber-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />One or more items are out of stock.</div>}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleConfirm} disabled={processing || !allSelectionsValid || !allItemsHaveStock}
              className="px-3 py-1.5 text-xs bg-amazon-blue text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5">
              {processing ? <><RefreshCcw size={12} className="animate-spin" /> Reserving…</> : 'Reserve & Process'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Bulk Process Modal ────────────────────────────────────────────────────────

interface BulkOrderInventory {
  orderId:      string
  amazonOrderId: string
  items:        OrderItemInventory[]
  asinMap:      Record<string, string | null>  // orderItemId → asin
  allFG:        boolean  // every item can be auto-reserved from FG
}

function BulkProcessModal({
  orderInventories,
  onClose,
  onProcessed,
}: {
  orderInventories: BulkOrderInventory[]
  onClose:    () => void
  onProcessed: () => void
}) {
  // selections: orderId → orderItemId → ReservationSelection
  const [selections, setSelections] = useState<Record<string, Record<string, ReservationSelection>>>(() => {
    const init: Record<string, Record<string, ReservationSelection>> = {}
    for (const oi of orderInventories) {
      init[oi.orderId] = {}
      for (const item of oi.items) {
        if (!item.productId || item.locations.length === 0) continue
        // Prefer grade-matching FG location with enough stock, then best qty
        const fg   = item.locations.find(l =>
          l.isFinishedGoods && l.qty >= item.quantityOrdered
          && (item.gradeId ? l.gradeId === item.gradeId : true)
        )
        const best = fg ?? item.locations.find(l => l.qty >= item.quantityOrdered) ?? item.locations[0]
        init[oi.orderId][item.orderItemId] = {
          orderItemId: item.orderItemId,
          productId:   item.productId,
          locationId:  best.locationId,
          qtyReserved: Math.min(item.quantityOrdered, best.qty),
          gradeId:     item.gradeId ?? null,
        }
      }
    }
    return init
  })

  const [processing, setProcessing] = useState(false)
  const [results, setResults]       = useState<{ orderId: string; success: boolean; error?: string }[] | null>(null)
  const [expanded, setExpanded]     = useState<Record<string, boolean>>(() =>
    Object.fromEntries(orderInventories.map(o => [o.orderId, !o.allFG]))
  )

  function toggleExpand(orderId: string) {
    setExpanded(p => ({ ...p, [orderId]: !p[orderId] }))
  }

  function setSelection(orderId: string, orderItemId: string, sel: ReservationSelection) {
    setSelections(p => ({ ...p, [orderId]: { ...p[orderId], [orderItemId]: sel } }))
  }

  function isOrderValid(oi: BulkOrderInventory) {
    for (const item of oi.items) {
      if (!item.productId) return false
      const sel = selections[oi.orderId]?.[item.orderItemId]
      if (!sel) return false
      const loc = item.locations.find(l => l.locationId === sel.locationId)
      if (!loc || sel.qtyReserved < 1 || sel.qtyReserved > loc.qty) return false
    }
    return true
  }

  const allValid = orderInventories.every(isOrderValid)

  async function handleConfirm() {
    if (!allValid || processing) return
    setProcessing(true)
    try {
      const payload = orderInventories.map(oi => ({
        orderId:      oi.orderId,
        reservations: Object.values(selections[oi.orderId] ?? {}),
      }))
      const res  = await fetch('/api/orders/bulk-process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orders: payload }),
      })
      const data = await res.json()
      setResults(data.results)
      if (data.failed === 0) {
        setTimeout(() => { onProcessed() }, 1200)
      }
    } catch (err) {
      setResults([{ orderId: 'all', success: false, error: err instanceof Error ? err.message : 'Request failed' }])
    } finally {
      setProcessing(false)
    }
  }

  const totalOrders    = orderInventories.length
  const autoFGCount    = orderInventories.filter(o => o.allFG).length
  const needInputCount = totalOrders - autoFGCount

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <ClipboardCheck size={15} className="text-amazon-blue" />
              Process {totalOrders} Order{totalOrders !== 1 ? 's' : ''}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              {autoFGCount > 0 && <span className="text-green-600">{autoFGCount} auto-reserve from Finished Goods</span>}
              {autoFGCount > 0 && needInputCount > 0 && <span className="text-gray-400"> · </span>}
              {needInputCount > 0 && <span className="text-amber-600">{needInputCount} require location selection</span>}
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        {/* Results view */}
        {results ? (
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-2">
            {results.map(r => {
              const oi = orderInventories.find(o => o.orderId === r.orderId)
              return (
                <div key={r.orderId} className={clsx(
                  'flex items-start gap-2 p-3 rounded-lg border text-xs',
                  r.success ? 'bg-green-50 border-green-200' : 'bg-red-50 border-red-200',
                )}>
                  <span className={r.success ? 'text-green-600' : 'text-red-500'}>
                    {r.success ? '✓' : '✗'}
                  </span>
                  <span className={clsx('font-mono font-medium', r.success ? 'text-green-800' : 'text-red-800')}>
                    {oi?.amazonOrderId ?? r.orderId}
                  </span>
                  {r.error && <span className="text-red-600 ml-1">{r.error}</span>}
                </div>
              )
            })}
          </div>
        ) : (
          /* Order list */
          <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
            {orderInventories.map(oi => {
              const isValid = isOrderValid(oi)
              const isOpen  = expanded[oi.orderId]
              return (
                <div key={oi.orderId} className={clsx(
                  'rounded-lg border',
                  oi.allFG ? 'border-green-200' : 'border-gray-200',
                )}>
                  {/* Order header */}
                  <button
                    type="button"
                    className={clsx(
                      'w-full flex items-center gap-2 px-3 py-2 text-left rounded-t-lg',
                      oi.allFG ? 'bg-green-50' : 'bg-gray-50',
                    )}
                    onClick={() => toggleExpand(oi.orderId)}
                  >
                    <span className="text-[13px] font-semibold text-gray-900 leading-tight flex-1">{oi.amazonOrderId}</span>
                    {oi.allFG && (
                      <span className="text-[10px] bg-green-100 text-green-700 px-2 py-0.5 rounded-full font-semibold shrink-0">
                        Auto FG
                      </span>
                    )}
                    {!oi.allFG && !isValid && (
                      <span className="text-[10px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full font-semibold shrink-0">
                        Needs input
                      </span>
                    )}
                    {!oi.allFG && isValid && (
                      <span className="text-[10px] bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-semibold shrink-0">
                        Ready
                      </span>
                    )}
                    <ChevronDown size={12} className={clsx('text-gray-400 transition-transform shrink-0', isOpen && 'rotate-180')} />
                  </button>

                  {/* Item list */}
                  {isOpen && (
                    <div className="px-3 pb-3 pt-2 space-y-3">
                      {oi.items.map(item => {
                        const sel = selections[oi.orderId]?.[item.orderItemId]
                        const hasProduct = !!item.productId
                        const hasStock   = item.totalQtyAvailable >= item.quantityOrdered
                        const asin   = oi.asinMap[item.orderItemId] ?? null
                        const imgSrc = asin
                          ? `/api/asin-image?asin=${asin}`
                          : null
                        return (
                          <div key={item.orderItemId} className="rounded border border-gray-100 p-2.5 space-y-2 bg-white">
                            <div className="flex items-start gap-2">
                              {imgSrc ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={imgSrc}
                                  alt={item.sellerSku ?? 'Product'}
                                  width={44}
                                  height={44}
                                  className="rounded border border-gray-200 object-contain bg-gray-50 shrink-0"
                                  onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                                />
                              ) : (
                                <div className="w-[44px] h-[44px] rounded border border-gray-200 bg-gray-100 shrink-0 flex items-center justify-center">
                                  <Package size={16} className="text-gray-300" />
                                </div>
                              )}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-gray-50 pl-2.5 pr-2 py-0.5">
                                    <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.sellerSku ?? '—'}</span>
                                    {item.gradeName && (
                                      <span className="inline-flex items-center rounded-full bg-indigo-100 text-indigo-700 px-1.5 py-0.5 text-[10px] font-bold leading-none">
                                        {item.gradeName}
                                      </span>
                                    )}
                                  </span>
                                </div>
                                <p className="text-[11px] text-gray-400 truncate leading-snug">{item.title ?? '—'}</p>
                                <p className="text-xs text-gray-400">Qty: <strong>{item.quantityOrdered}</strong></p>
                              </div>
                              {!hasProduct && <span className="inline-flex items-center gap-1 text-[10px] bg-gradient-to-r from-red-500 to-rose-500 text-white px-2 py-0.5 rounded font-semibold shrink-0 shadow-sm"><span className="h-1.5 w-1.5 rounded-full bg-white/70 animate-pulse shrink-0" />Out of Stock</span>}
                              {hasProduct && !hasStock && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-medium shrink-0">Out of stock</span>}
                              {hasProduct && hasStock && <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded font-medium shrink-0">{item.totalQtyAvailable} avail</span>}
                            </div>
                            {hasProduct && item.locations.length > 0 && (
                              <div className="space-y-1">
                                <label className="text-[10px] font-medium text-gray-500 flex items-center gap-1">
                                  <MapPin size={9} /> Location
                                </label>
                                <select
                                  value={sel?.locationId ?? ''}
                                  onChange={e => {
                                    const loc = item.locations.find(l => l.locationId === e.target.value)
                                    if (!loc || !item.productId) return
                                    setSelection(oi.orderId, item.orderItemId, {
                                      orderItemId: item.orderItemId,
                                      productId:   item.productId,
                                      locationId:  loc.locationId,
                                      qtyReserved: Math.min(sel?.qtyReserved ?? item.quantityOrdered, loc.qty),
                                      gradeId:     item.gradeId ?? null,
                                    })
                                  }}
                                  className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue"
                                >
                                  {item.locations.map(loc => (
                                    <option key={loc.locationId} value={loc.locationId}>
                                      {loc.isFinishedGoods ? '★ ' : ''}{loc.warehouseName} › {loc.locationName}
                                      {loc.gradeName ? ` [${loc.gradeName}]` : ''} — {loc.qty} avail
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            {hasProduct && item.locations.length === 0 && (
                              <p className="text-xs text-gray-400 italic">No inventory found for this SKU.</p>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Footer */}
        <div className="px-5 py-3 border-t shrink-0 flex gap-2 justify-end">
          {results ? (
            <button onClick={onClose} className="px-4 py-1.5 text-xs bg-amazon-blue text-white rounded-lg hover:bg-blue-700">
              Close
            </button>
          ) : (
            <>
              <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">
                Cancel
              </button>
              <button
                onClick={handleConfirm}
                disabled={processing || !allValid}
                className="px-4 py-1.5 text-xs bg-amazon-blue text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {processing
                  ? <><RefreshCcw size={12} className="animate-spin" /> Processing…</>
                  : <><ClipboardCheck size={12} /> Process {totalOrders} Order{totalOrders !== 1 ? 's' : ''}</>
                }
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Verify Order Modal ────────────────────────────────────────────────────────

type SerialState = { value: string; valid: boolean | null; message: string; checking: boolean }

function VerifyOrderModal({ order, onClose, onVerified }: {
  order: Order; onClose: () => void; onVerified: () => void
}) {
  const [status, setStatus]         = useState<VerificationStatus | null>(null)
  const [loading, setLoading]       = useState(true)
  const [loadErr, setLoadErr]       = useState<string | null>(null)
  const [printingLabel, setPrintingLabel] = useState(false)

  // serialInputs: Record<"orderItemId-index", SerialState>
  const [serialInputs, setSerialInputs] = useState<Record<string, SerialState>>({})
  const serialInputsRef = useRef<Record<string, SerialState>>({})
  // Keep ref in sync with state
  useEffect(() => { serialInputsRef.current = serialInputs }, [serialInputs])
  const debounceRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({})

  const [submitting, setSubmitting] = useState(false)
  const [submitErr, setSubmitErr]   = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    fetch(`/api/orders/${order.id}/verification-status`)
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((data: VerificationStatus) => {
        setStatus(data)
        // Pre-fill with any already-assigned serials
        const initial: Record<string, SerialState> = {}
        for (const item of data.items) {
          if (!item.isSerializable) continue
          for (let i = 0; i < item.quantityOrdered; i++) {
            const key = `${item.orderItemId}-${i}`
            const existing = item.assignedSerials[i] ?? ''
            initial[key] = { value: existing, valid: existing ? true : null, message: '', checking: false }
          }
        }
        setSerialInputs(initial)
      })
      .catch(e => setLoadErr(e instanceof Error ? e.message : 'Failed to load verification status'))
      .finally(() => setLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const validateSerial = useCallback((key: string, sn: string, sku: string, immediate = false, gradeId?: string | null) => {
    if (!sn.trim()) {
      setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, valid: null, message: '', checking: false } }))
      return
    }
    // Check for duplicate serial across other fields
    const trimmed = sn.trim().toUpperCase()
    const isDuplicate = Object.entries(serialInputsRef.current).some(
      ([k, s]) => k !== key && s.value.trim().toUpperCase() === trimmed && s.valid !== false
    )
    if (isDuplicate) {
      if (immediate) playTone(false)
      setSerialInputs(prev => ({ ...prev, [key]: { value: sn, valid: false, message: 'Duplicate serial detected', checking: false } }))
      if (immediate) {
        setTimeout(() => {
          setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false } }))
        }, 1500)
      }
      return
    }
    // Mark as checking
    setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, checking: true, valid: null, message: '' } }))
    // Debounce (skip if immediate — e.g. scanner Enter)
    if (debounceRefs.current[key]) clearTimeout(debounceRefs.current[key])
    const doValidate = async () => {
      try {
        let url = `/api/serials/validate?sn=${encodeURIComponent(sn.trim())}&sku=${encodeURIComponent(sku)}`
        if (gradeId) url += `&gradeId=${encodeURIComponent(gradeId)}`
        const res = await fetch(url)
        const data: { valid: boolean; reason?: string; detail?: string; location?: string } = await res.json()
        setSerialInputs(prev => ({
          ...prev,
          [key]: { value: sn, valid: data.valid, message: data.valid ? (data.location ?? '✓ Valid') : (data.detail ?? 'Invalid'), checking: false },
        }))
        if (immediate) {
          playTone(data.valid)
          if (data.valid) {
            // Auto-focus the next empty serial input
            setTimeout(() => {
              const all = Array.from(document.querySelectorAll<HTMLInputElement>('input[data-serial-key]'))
              const curIdx = all.findIndex(el => el.dataset.serialKey === key)
              for (let j = curIdx + 1; j < all.length; j++) {
                if (!all[j].value.trim()) { all[j].focus(); break }
              }
            }, 50)
          } else {
            // Show error briefly, then clear so user can scan another
            setTimeout(() => {
              setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false } }))
            }, 1500)
          }
        }
      } catch {
        setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], checking: false, valid: false, message: 'Validation error' } }))
        if (immediate) {
          playTone(false)
          setTimeout(() => {
            setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false } }))
          }, 1500)
        }
      }
    }
    if (immediate) { doValidate() } else { debounceRefs.current[key] = setTimeout(doValidate, 350) }
  }, [])

  const needsSerials = status?.items.some(i => i.isSerializable) ?? false

  const allSerialsValid = (() => {
    if (!status) return false
    for (const item of status.items) {
      if (!item.isSerializable) continue
      for (let i = 0; i < item.quantityOrdered; i++) {
        const key = `${item.orderItemId}-${i}`
        const state = serialInputs[key]
        if (!state || !state.valid || state.checking) return false
      }
    }
    return true
  })()

  const canConfirm = !needsSerials || allSerialsValid

  async function printLabel() {
    if (!(await confirmReprint(order.id))) return
    setPrintingLabel(true)
    try {
      const res = await fetch(`/api/orders/${order.id}/label`)
      if (!res.ok) { const j = await res.json(); throw new Error(j.error ?? 'Failed to fetch label') }
      const data: { labelData: string; labelFormat: string; trackingNumber: string } = await res.json()
      downloadLabelData(data.labelData, data.labelFormat, `label-${order.amazonOrderId}`)
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to print label') }
    finally { setPrintingLabel(false) }
  }

  async function handleConfirm() {
    if (!status || !canConfirm) return
    setSubmitting(true); setSubmitErr(null)
    try {
      // Build assignments only for serializable items
      const assignments = status.items
        .filter(item => item.isSerializable)
        .map(item => ({
          orderItemId:   item.orderItemId,
          serialNumbers: Array.from({ length: item.quantityOrdered }, (_, i) =>
            serialInputs[`${item.orderItemId}-${i}`]?.value.trim() ?? ''
          ).filter(Boolean),
        }))
        .filter(a => a.serialNumbers.length > 0)

      await apiPost(`/api/orders/${order.id}/serialize`, { assignments })
      onVerified()
    } catch (e) { setSubmitErr(e instanceof Error ? e.message : 'Failed to complete verification') }
    finally { setSubmitting(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Hash size={15} className="text-purple-600" /> Verify & Serialize Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.amazonOrderId}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading && <div className="flex items-center gap-2 text-sm text-gray-500 py-4"><RefreshCcw size={13} className="animate-spin" /> Loading…</div>}
          {loadErr && <div className="flex items-start gap-2 p-3 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{loadErr}</div>}

          {!loading && status && (<>
            {/* Label / Tracking */}
            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-gray-500 mb-0.5">Tracking Number</p>
                <p className="font-mono text-sm font-bold text-gray-900">{status.trackingNumber ?? '—'}</p>
              </div>
              {status.hasLabel && (
                <button onClick={printLabel} disabled={printingLabel}
                  className="flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-semibold bg-gray-800 text-white hover:bg-gray-900 disabled:opacity-50">
                  {printingLabel ? <RefreshCcw size={11} className="animate-spin" /> : <Printer size={11} />}
                  Print Label
                </button>
              )}
            </div>

            {/* Serial number section */}
            {!needsSerials && (
              <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-700 flex items-center gap-2">
                <CheckCircle2 size={14} />
                No serializable items — ready to confirm shipment.
              </div>
            )}

            {needsSerials && status.items.map(item => {
              if (!item.isSerializable) return (
                <div key={item.orderItemId} className="rounded-lg border border-gray-100 bg-gray-50 p-3 flex items-center justify-between">
                  <div>
                    <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                    <span className="text-xs text-gray-400 ml-2">×{item.quantityOrdered}</span>
                    {item.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}
                    <p className="text-[11px] text-gray-400 truncate leading-snug mt-0.5">{item.title ?? '—'}</p>
                  </div>
                  <span className="text-xs text-gray-400 italic">Not serializable</span>
                </div>
              )

              return (
                <div key={item.orderItemId} className="rounded-lg border border-gray-200 p-3 space-y-2">
                  <div>
                    <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                    <span className="text-xs text-gray-500 ml-2">×{item.quantityOrdered}</span>
                    {(item.mappedGradeName || item.gradeName) && (
                      <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName ?? item.gradeName!} size="xs" /></span>
                    )}
                    <p className="text-[11px] text-gray-400 truncate leading-snug">{item.title ?? '—'}</p>
                  </div>
                  <div className="space-y-1.5">
                    {Array.from({ length: item.quantityOrdered }, (_, i) => {
                      const key   = `${item.orderItemId}-${i}`
                      const state = serialInputs[key] ?? { value: '', valid: null, message: '', checking: false }
                      // For BackMarket orders, show the expected serial from the BM Serialize step
                      const bmItem = order.orderSource === 'backmarket'
                        ? order.items.find(oi => oi.orderItemId === item.orderItemId)
                        : null
                      const expectedSerial = bmItem?.bmSerials?.[i]
                      return (
                        <div key={key} className="space-y-0.5">
                          {expectedSerial && (
                            <p className="text-[10px] text-purple-600 font-medium pl-6">
                              EXPECTED SERIAL #: <span className="font-mono">{expectedSerial}</span>
                            </p>
                          )}
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-400 w-4 shrink-0">#{i + 1}</span>
                            <input
                              type="text"
                              data-serial-key={key}
                              placeholder="Scan or enter serial…"
                              value={state.value}
                              onChange={e => validateSerial(key, e.target.value, item.sellerSku ?? '', false, item.gradeId)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  const val = (e.target as HTMLInputElement).value
                                  if (val.trim()) validateSerial(key, val, item.sellerSku ?? '', true, item.gradeId)
                                }
                              }}
                              className={clsx(
                                'flex-1 h-8 rounded border px-2 text-xs font-mono focus:outline-none focus:ring-1',
                                state.valid === true  ? 'border-green-400 bg-green-50 focus:ring-green-400' :
                                state.valid === false ? 'border-red-400   bg-red-50   focus:ring-red-400' :
                                'border-gray-300 focus:ring-amazon-blue',
                              )}
                            />
                            <div className="w-5 shrink-0">
                              {state.checking && <RefreshCcw size={12} className="animate-spin text-gray-400" />}
                              {!state.checking && state.valid === true  && <CheckCircle2 size={14} className="text-green-500" />}
                              {!state.checking && state.valid === false && <AlertCircle  size={14} className="text-red-500" />}
                            </div>
                          </div>
                          {/* Warn if entered serial doesn't match expected BM serial */}
                          {expectedSerial && state.value.trim() && state.valid === true
                            && state.value.trim().toUpperCase() !== expectedSerial.trim().toUpperCase() && (
                            <div className="flex items-start gap-1.5 pl-6 py-1 px-2 rounded bg-amber-50 border border-amber-200 text-amber-800">
                              <AlertTriangle size={11} className="shrink-0 mt-0.5" />
                              <div className="text-[10px]">
                                <p className="font-semibold">Serial mismatch — expected <span className="font-mono">{expectedSerial}</span></p>
                                <p className="text-amber-600 mt-0.5">
                                  This serial differs from the one assigned during BackMarket serialization.{' '}
                                  <button type="button" className="underline font-medium hover:text-amber-800"
                                    onClick={() => validateSerial(key, expectedSerial, item.sellerSku ?? '', false, item.gradeId)}>
                                    Use expected serial
                                  </button>{' '}
                                  or proceed with the current one.
                                </p>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {/* Validation message (show the last non-empty one) */}
                    {Object.entries(serialInputs)
                      .filter(([k]) => k.startsWith(item.orderItemId))
                      .map(([k, s]) => s.message ? (
                        <p key={k} className={clsx('text-xs pl-6', s.valid ? 'text-green-600' : 'text-red-600')}>
                          {s.message}
                        </p>
                      ) : null)
                    }
                  </div>
                </div>
              )
            })}
          </>)}
        </div>

        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {submitErr && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{submitErr}</div>}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleConfirm} disabled={submitting || !canConfirm || loading}
              className="px-3 py-1.5 text-xs bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50 flex items-center gap-1.5">
              {submitting ? <><RefreshCcw size={12} className="animate-spin" /> Confirming…</> : <><CheckCircle2 size={12} /> Confirm & Mark Shipped</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Wholesale Process Modal ───────────────────────────────────────────────────
// Mirrors ProcessOrderModal but uses wholesale inventory/process endpoints
// and the emerald color scheme.

function WholesaleProcessModal({ order, onClose, onProcessed }: {
  order: Order; onClose: () => void; onProcessed: () => void
}) {
  const [inventoryData, setInventoryData] = useState<OrderInventoryData | null>(null)
  const [loading, setLoading]             = useState(true)
  const [loadErr, setLoadErr]             = useState<string | null>(null)
  const [selections, setSelections]       = useState<Record<string, ReservationSelection>>({})
  const [processing, setProcessing]       = useState(false)
  const [processErr, setProcessErr]       = useState<string | null>(null)

  useEffect(() => {
    setLoading(true); setLoadErr(null)
    fetch(`/api/wholesale/orders/${order.id}/inventory`)
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((data: OrderInventoryData) => {
        setInventoryData(data)
        const initial: Record<string, ReservationSelection> = {}
        for (const item of data.items) {
          if (!item.productId || item.locations.length === 0) continue
          const best = item.locations.find(l => l.qty >= item.quantityOrdered) ?? item.locations[0]
          initial[item.orderItemId] = {
            orderItemId: item.orderItemId, productId: item.productId,
            locationId: best.locationId, qtyReserved: Math.min(item.quantityOrdered, best.qty),
            gradeId: best.gradeId ?? null,
          }
        }
        setSelections(initial)
      })
      .catch(e => setLoadErr(e instanceof Error ? e.message : 'Failed to load inventory'))
      .finally(() => setLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const allItemsHaveStock = inventoryData?.items.every(item =>
    !item.productId ? false : item.totalQtyAvailable >= item.quantityOrdered
  ) ?? false

  const allSelectionsValid = inventoryData?.items.every(item => {
    if (!item.productId) return false
    const sel = selections[item.orderItemId]
    if (!sel) return false
    const loc = item.locations.find(l => l.locationId === sel.locationId)
    return loc && sel.qtyReserved >= 1 && sel.qtyReserved <= loc.qty
  }) ?? false

  async function handleConfirm() {
    if (!allSelectionsValid) return
    setProcessing(true); setProcessErr(null)
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/process`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservations: Object.values(selections) }),
      })
      if (!res.ok) {
        const j = await res.json()
        throw new Error(j.error ?? `HTTP ${res.status}`)
      }
      onProcessed()
    } catch (e) { setProcessErr(e instanceof Error ? e.message : 'Failed to process order') }
    finally { setProcessing(false) }
  }

  const orderLabel = order.wholesaleOrderNumber ?? order.amazonOrderId

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <ClipboardCheck size={15} className="text-emerald-600" /> Process Wholesale Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{orderLabel}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
          {loading && <div className="flex items-center gap-2 text-sm text-gray-500 py-4"><RefreshCcw size={13} className="animate-spin" /> Loading inventory…</div>}
          {loadErr && <div className="flex items-start gap-2 p-3 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{loadErr}</div>}
          {!loading && inventoryData && inventoryData.items.map(item => {
            const sel        = selections[item.orderItemId]
            const hasProduct = !!item.productId
            const hasStock   = item.totalQtyAvailable >= item.quantityOrdered
            return (
              <div key={item.orderItemId} className="rounded-lg border border-gray-200 p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-semibold text-gray-900 leading-tight">{item.sellerSku ?? '—'}</p>
                    <p className="text-[11px] text-gray-400 truncate leading-snug">{item.title ?? '—'}</p>
                    <p className="text-xs text-gray-400 mt-0.5">Qty: <strong>{item.quantityOrdered}</strong></p>
                  </div>
                  {!hasProduct && <span className="inline-flex items-center gap-1 text-[10px] bg-gradient-to-r from-red-500 to-rose-500 text-white px-2 py-0.5 rounded font-semibold shrink-0 shadow-sm"><span className="h-1.5 w-1.5 rounded-full bg-white/70 animate-pulse shrink-0" />Out of Stock</span>}
                  {hasProduct && !hasStock && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded font-medium shrink-0">Out of stock</span>}
                  {hasProduct && hasStock && <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-medium shrink-0">{item.totalQtyAvailable} available</span>}
                </div>
                {hasProduct && item.locations.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-gray-600 flex items-center gap-1"><MapPin size={10} /> Location &amp; Grade</label>
                    <select value={`${sel?.locationId ?? ''}::${sel?.gradeId ?? ''}`} onChange={e => {
                      const [locId, grId] = e.target.value.split('::')
                      const loc = item.locations.find(l => l.locationId === locId && (l.gradeId ?? '') === (grId ?? ''))
                      if (!loc || !item.productId) return
                      setSelections(prev => ({
                        ...prev,
                        [item.orderItemId]: {
                          orderItemId: item.orderItemId, productId: item.productId!,
                          locationId: loc.locationId, qtyReserved: Math.min(prev[item.orderItemId]?.qtyReserved ?? item.quantityOrdered, loc.qty),
                          gradeId: loc.gradeId ?? null,
                        },
                      }))
                    }} className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                      {item.locations.map(loc => (
                        <option key={`${loc.locationId}::${loc.gradeId ?? ''}`} value={`${loc.locationId}::${loc.gradeId ?? ''}`}>
                          {loc.warehouseName} › {loc.locationName}
                          {loc.gradeName ? ` [Grade ${loc.gradeName}]` : ''} — {loc.qty} avail
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-2">
                      <label className="text-xs font-medium text-gray-600">Qty to reserve</label>
                      <input type="number" min={1} max={item.locations.find(l => l.locationId === sel?.locationId && (l.gradeId ?? null) === (sel?.gradeId ?? null))?.qty ?? item.quantityOrdered} value={sel?.qtyReserved ?? item.quantityOrdered}
                        onChange={e => {
                          const v = Math.max(1, parseInt(e.target.value) || 1)
                          setSelections(prev => ({ ...prev, [item.orderItemId]: { ...prev[item.orderItemId], qtyReserved: v } }))
                        }}
                        className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-emerald-500" />
                      <span className="text-xs text-gray-400">of {item.quantityOrdered}</span>
                    </div>
                  </div>
                )}
                {hasProduct && item.locations.length === 0 && <p className="text-xs text-gray-500 italic">No inventory found for this SKU.</p>}
              </div>
            )
          })}
        </div>
        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {processErr && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{processErr}</div>}
          {!allItemsHaveStock && !loading && <div className="flex items-start gap-2 p-2 rounded bg-amber-50 border border-amber-200 text-amber-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />One or more items are out of stock.</div>}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleConfirm} disabled={processing || !allSelectionsValid || !allItemsHaveStock}
              className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
              {processing ? <><RefreshCcw size={12} className="animate-spin" /> Reserving…</> : 'Reserve & Process'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Wholesale Serialize Modal ─────────────────────────────────────────────────

type WholesaleSerialState = { value: string; valid: boolean | null; message: string; checking: boolean; serialId?: string }

function WholesaleSerializeModal({ order, onClose, onSaved }: {
  order: Order; onClose: () => void; onSaved: () => void
}) {
  const [serialInputs, setSerialInputs] = useState<Record<string, WholesaleSerialState>>({})
  const debounceRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitErr, setSubmitErr]   = useState<string | null>(null)

  const [bulkPasting, setBulkPasting] = useState(false)
  const [bulkErrors, setBulkErrors]   = useState<string[]>([])

  const serializableItems = order.items.filter(i => i.isSerializable)

  const totalSerialsNeeded = serializableItems.reduce((sum, i) => sum + i.quantityOrdered, 0)

  // Bulk paste: auto-match serials to order items by product
  const handleBulkPaste = useCallback(async (text: string) => {
    const lines = text.split(/[\n\r\t,;]+/).map(s => s.trim()).filter(Boolean)
    if (lines.length === 0) return
    setBulkPasting(true)
    setBulkErrors([])
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/auto-match-serials`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serials: lines }),
      })
      const data: { results?: Record<string, { valid: boolean; serialId?: string; orderItemId?: string; sku?: string; location?: string; reason?: string; detail?: string }>; error?: string } = await res.json()
      if (!res.ok || !data.results) {
        setBulkErrors([data.error || `Validation failed (${res.status})`])
        playTone(false)
        return
      }

      // Group valid results by orderItemId
      const byItem = new Map<string, { sn: string; serialId: string; location: string }[]>()
      const errors: string[] = []
      for (const sn of lines) {
        const r = data.results[sn]
        if (!r) { errors.push(`${sn}: no response`); continue }
        if (!r.valid) { errors.push(`${sn}: ${r.detail ?? r.reason ?? 'invalid'}`); continue }
        const arr = byItem.get(r.orderItemId!) ?? []
        arr.push({ sn, serialId: r.serialId!, location: r.location ?? '' })
        byItem.set(r.orderItemId!, arr)
      }
      setBulkErrors(errors)

      // Fill serial inputs from matched results
      setSerialInputs(prev => {
        const next = { ...prev }
        for (const [orderItemId, matched] of Array.from(byItem.entries())) {
          matched.forEach((m, i) => {
            const key = `${orderItemId}-${i}`
            next[key] = { value: m.sn, valid: true, message: m.location || '✓ Valid', checking: false, serialId: m.serialId }
          })
        }
        return next
      })

      if (errors.length === 0) playTone(true)
      else playTone(false)
    } catch {
      setBulkErrors(['Failed to validate serials — try again'])
      playTone(false)
    } finally {
      setBulkPasting(false)
    }
  }, [order.id])

  // Pre-fill from existing serial assignments
  useEffect(() => {
    const initial: Record<string, WholesaleSerialState> = {}
    const existingByItem = new Map<string, { serialNumber: string; id: string }[]>()
    for (const sa of (order.serialAssignments ?? [])) {
      const arr = existingByItem.get(sa.orderItemId) ?? []
      arr.push({ serialNumber: sa.inventorySerial.serialNumber, id: sa.id })
      existingByItem.set(sa.orderItemId, arr)
    }

    for (const item of serializableItems) {
      const existing = existingByItem.get(item.orderItemId) ?? []
      for (let i = 0; i < item.quantityOrdered; i++) {
        const key = `${item.orderItemId}-${i}`
        if (existing[i]) {
          initial[key] = { value: existing[i].serialNumber, valid: null, message: '', checking: false }
        } else {
          initial[key] = { value: '', valid: null, message: '', checking: false }
        }
      }
    }
    setSerialInputs(initial)

    // Re-validate existing serials using batch endpoint
    for (const item of serializableItems) {
      const existing = existingByItem.get(item.orderItemId) ?? []
      const snList = existing.slice(0, item.quantityOrdered).map(e => e.serialNumber)
      if (snList.length > 0) {
        validateBatch(snList, item.orderItemId, item.sellerSku ?? '', item.gradeId)
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const orderIdRef = useRef(order.id)

  const validateSerial = useCallback((key: string, sn: string, sku: string, immediate = false, gradeId?: string | null) => {
    if (!sn.trim()) {
      setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, valid: null, message: '', checking: false, serialId: undefined } }))
      return
    }
    setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, checking: true, valid: null, message: '', serialId: undefined } }))
    if (debounceRefs.current[key]) clearTimeout(debounceRefs.current[key])
    const doValidate = async () => {
      try {
        let url = `/api/serials/validate?sn=${encodeURIComponent(sn.trim())}&sku=${encodeURIComponent(sku)}`
        if (gradeId) url += `&gradeId=${encodeURIComponent(gradeId)}`
        url += `&excludeSalesOrderId=${encodeURIComponent(orderIdRef.current)}`
        const res = await fetch(url)
        const data: { valid: boolean; reason?: string; detail?: string; location?: string; serialId?: string } = await res.json()
        setSerialInputs(prev => ({
          ...prev,
          [key]: {
            value: sn,
            valid: data.valid,
            message: data.valid ? (data.location ?? '✓ Valid') : (data.detail ?? 'Invalid'),
            checking: false,
            serialId: data.valid ? data.serialId : undefined,
          },
        }))
        if (immediate) {
          playTone(data.valid)
          if (!data.valid) {
            setTimeout(() => {
              setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false, serialId: undefined } }))
            }, 1500)
          }
        }
      } catch {
        setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], checking: false, valid: false, message: 'Validation error', serialId: undefined } }))
        if (immediate) {
          playTone(false)
          setTimeout(() => {
            setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false, serialId: undefined } }))
          }, 1500)
        }
      }
    }
    if (immediate) { doValidate() } else { debounceRefs.current[key] = setTimeout(doValidate, 350) }
  }, [])

  // Batch validate: single API call for many serials (used by bulk paste)
  const validateBatch = useCallback(async (
    snList: string[],
    itemOrderItemId: string,
    sku: string,
    gradeId?: string | null,
  ) => {
    if (snList.length === 0) return

    // Mark all as checking
    setSerialInputs(prev => {
      const next = { ...prev }
      snList.forEach((sn, i) => {
        const key = `${itemOrderItemId}-${i}`
        next[key] = { value: sn, checking: true, valid: null, message: '', serialId: undefined }
      })
      return next
    })

    try {
      const res = await fetch('/api/serials/validate-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serials: snList,
          sku,
          gradeId: gradeId || null,
          excludeSalesOrderId: orderIdRef.current,
        }),
      })
      const data: { results: Record<string, { valid: boolean; serialId?: string; location?: string; reason?: string; detail?: string }> } = await res.json()

      setSerialInputs(prev => {
        const next = { ...prev }
        snList.forEach((sn, i) => {
          const key = `${itemOrderItemId}-${i}`
          const result = data.results[sn]
          if (result) {
            next[key] = {
              value: sn,
              valid: result.valid,
              message: result.valid ? (result.location ?? '✓ Valid') : (result.detail ?? 'Invalid'),
              checking: false,
              serialId: result.valid ? result.serialId : undefined,
            }
          } else {
            next[key] = { value: sn, valid: false, message: 'No response for this serial', checking: false, serialId: undefined }
          }
        })
        return next
      })

      // Count results for tone
      const validCount = snList.filter(sn => data.results[sn]?.valid).length
      const invalidCount = snList.length - validCount
      if (invalidCount > 0) playTone(false)
      else playTone(true)
    } catch {
      // Mark all as failed but keep values (don't clear — let user retry)
      setSerialInputs(prev => {
        const next = { ...prev }
        snList.forEach((sn, i) => {
          const key = `${itemOrderItemId}-${i}`
          next[key] = { value: sn, valid: false, message: 'Validation error — try again', checking: false, serialId: undefined }
        })
        return next
      })
      playTone(false)
    }
  }, [])

  const allSerialsValid = (() => {
    for (const item of serializableItems) {
      for (let i = 0; i < item.quantityOrdered; i++) {
        const key = `${item.orderItemId}-${i}`
        const state = serialInputs[key]
        if (!state || !state.valid || state.checking) return false
      }
    }
    return true
  })()

  async function handleSave() {
    if (!allSerialsValid) return
    setSubmitting(true); setSubmitErr(null)
    try {
      const serials: { serialNumber: string; salesOrderItemId: string }[] = []
      for (const item of serializableItems) {
        for (let i = 0; i < item.quantityOrdered; i++) {
          const key = `${item.orderItemId}-${i}`
          const state = serialInputs[key]
          if (state?.valid && state.value.trim()) {
            serials.push({ serialNumber: state.value.trim(), salesOrderItemId: item.orderItemId })
          }
        }
      }
      const res = await fetch(`/api/wholesale/orders/${order.id}/serialize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serials }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      onSaved()
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : 'Failed to save serials')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Hash size={15} className="text-purple-600" /> Serialize Wholesale Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.wholesaleOrderNumber ?? order.amazonOrderId}</p>
            {order.wholesaleCustomerName && (
              <p className="text-xs text-gray-400 mt-0.5">{order.wholesaleCustomerName}</p>
            )}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Global bulk paste */}
          <div className="rounded-lg border border-dashed border-purple-300 bg-purple-50/40 p-3">
            <p className="text-[10px] font-bold text-purple-500 uppercase tracking-wider mb-1.5">
              Bulk Paste — All SKUs ({totalSerialsNeeded} serial{totalSerialsNeeded !== 1 ? 's' : ''} needed)
            </p>
            <textarea
              placeholder={`Paste all ${totalSerialsNeeded} serials here (one per line) — they'll auto-match to the correct SKU…`}
              rows={3}
              disabled={bulkPasting}
              className="w-full rounded border border-purple-200 px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-purple-500 resize-none placeholder:text-gray-400 disabled:opacity-50"
              onPaste={e => {
                e.preventDefault()
                const text = e.clipboardData.getData('text')
                handleBulkPaste(text)
                ;(e.target as HTMLTextAreaElement).value = ''
              }}
              onChange={e => {
                const text = e.target.value
                if (text.includes('\n') || text.includes('\t')) {
                  handleBulkPaste(text)
                  e.target.value = ''
                }
              }}
            />
            {bulkPasting && (
              <div className="flex items-center gap-2 text-xs text-purple-500 mt-1">
                <RefreshCcw size={11} className="animate-spin" /> Matching serials to order items…
              </div>
            )}
            {bulkErrors.length > 0 && (
              <div className="mt-2 space-y-0.5">
                {bulkErrors.map((err, i) => (
                  <p key={i} className="text-xs text-red-600 font-mono">{err}</p>
                ))}
              </div>
            )}
          </div>

          {/* Order Items with serial inputs */}
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">
              Assign Serial Numbers
            </p>
            <div className="space-y-3">
              {order.items.map(item => (
                <div key={item.id} className={clsx('rounded-lg border p-3 space-y-2', item.isSerializable ? 'border-gray-200' : 'border-gray-100 bg-gray-50/60')}>
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                      <span className="text-xs text-gray-400 ml-2">×{item.quantityOrdered}</span>
                      {item.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}
                      {item.title && <p className="text-[11px] text-gray-400 truncate leading-snug mt-0.5">{item.title}</p>}
                    </div>
                    {!item.isSerializable && <span className="text-[9px] text-gray-400 italic shrink-0">Not serializable</span>}
                  </div>
                  {item.isSerializable && (
                    <div className="space-y-1.5">
                      {/* Bulk paste area */}
                      <div className="mb-1">
                        <textarea
                          placeholder={`Paste up to ${item.quantityOrdered} serials (one per line)…`}
                          rows={2}
                          className="w-full rounded border border-dashed border-gray-300 px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-purple-500 resize-none placeholder:text-gray-400"
                          onPaste={e => {
                            e.preventDefault()
                            const text = e.clipboardData.getData('text')
                            const lines = text.split(/[\n\r\t]+/).map(s => s.trim()).filter(Boolean)
                            const snList = lines.slice(0, item.quantityOrdered)
                            if (snList.length > 0) {
                              validateBatch(snList, item.orderItemId, item.sellerSku ?? '', item.gradeId)
                            }
                            ;(e.target as HTMLTextAreaElement).value = ''
                          }}
                          onChange={e => {
                            const text = e.target.value
                            if (!text.includes('\n') && !text.includes('\t')) return
                            const lines = text.split(/[\n\r\t]+/).map(s => s.trim()).filter(Boolean)
                            if (lines.length > 1) {
                              const snList = lines.slice(0, item.quantityOrdered)
                              if (snList.length > 0) {
                                validateBatch(snList, item.orderItemId, item.sellerSku ?? '', item.gradeId)
                              }
                              e.target.value = ''
                            }
                          }}
                        />
                      </div>
                      {Array.from({ length: item.quantityOrdered }, (_, i) => {
                        const key   = `${item.orderItemId}-${i}`
                        const state = serialInputs[key] ?? { value: '', valid: null, message: '', checking: false }
                        return (
                          <div key={key} className="flex items-center gap-2">
                            <span className="text-xs text-gray-400 w-4 shrink-0">#{i + 1}</span>
                            <input
                              type="text"
                              data-serial-key={key}
                              placeholder="Scan or enter serial…"
                              value={state.value}
                              onChange={e => validateSerial(key, e.target.value, item.sellerSku ?? '', false, item.gradeId)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  const val = (e.target as HTMLInputElement).value
                                  if (val.trim()) validateSerial(key, val, item.sellerSku ?? '', true, item.gradeId)
                                }
                              }}
                              className={clsx(
                                'flex-1 h-8 rounded border px-2 text-xs font-mono focus:outline-none focus:ring-1',
                                state.valid === true  ? 'border-green-400 bg-green-50 focus:ring-green-400' :
                                state.valid === false ? 'border-red-400   bg-red-50   focus:ring-red-400' :
                                'border-gray-300 focus:ring-purple-500',
                              )}
                            />
                            <div className="w-5 shrink-0">
                              {state.checking && <RefreshCcw size={12} className="animate-spin text-gray-400" />}
                              {!state.checking && state.valid === true  && <CheckCircle2 size={14} className="text-green-500" />}
                              {!state.checking && state.valid === false && <AlertCircle  size={14} className="text-red-500" />}
                            </div>
                          </div>
                        )
                      })}
                      {Object.entries(serialInputs)
                        .filter(([k]) => k.startsWith(item.orderItemId))
                        .map(([k, s]) => s.message ? (
                          <p key={k} className={clsx('text-xs pl-6', s.valid ? 'text-green-600' : 'text-red-600')}>
                            {s.message}
                          </p>
                        ) : null)
                      }
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {submitErr && (
            <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs">
              <AlertCircle size={12} className="shrink-0 mt-0.5" />{submitErr}
            </div>
          )}
          {!allSerialsValid && (
            <p className="text-xs text-amber-700 flex items-center gap-1">
              <AlertCircle size={11} /> All serial numbers must be validated before saving.
            </p>
          )}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleSave} disabled={submitting || !allSerialsValid}
              className="px-3 py-1.5 text-xs bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-50 flex items-center gap-1.5">
              {submitting ? <><RefreshCcw size={12} className="animate-spin" /> Saving…</> : <><Hash size={12} /> Save Serials</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Wholesale Ship Modal ──────────────────────────────────────────────────────

// FedEx service codes (to derive carrier for stored label rows that have none).
const FEDEX_LABEL_CODES = new Set([
  'FEDEX_GROUND', 'GROUND_HOME_DELIVERY', 'FEDEX_EXPRESS_SAVER', 'FEDEX_2_DAY', 'FEDEX_2_DAY_AM',
  'STANDARD_OVERNIGHT', 'PRIORITY_OVERNIGHT', 'FIRST_OVERNIGHT', 'SMART_POST',
])
interface WholesaleLabelRow {
  id: string; trackingNumber: string; shipmentId?: string | null
  serviceLabel?: string | null; serviceCode: string
  shipmentCost?: number | string | null; currency?: string | null
  voided: boolean; createdAt: string
}

function WholesaleShipModal({ order, onClose, onShipped }: {
  order: Order; onClose: () => void; onShipped: () => void
}) {
  // Pre-fill from a purchased label: master tracking, carrier, and total cost.
  const [carrier, setCarrier]   = useState(order.hasShippingLabel ? (order.shipCarrier ?? '') : '')
  const [tracking, setTracking] = useState(order.hasShippingLabel ? (order.shipTracking ?? '') : '')
  const [shipCost, setShipCost] = useState(order.hasShippingLabel && order.actualShippingCost != null ? Number(order.actualShippingCost).toFixed(2) : '')
  const [pickup, setPickup] = useState(false)          // Customer Pickup — no carrier/tracking/cost
  const [pickupNote, setPickupNote] = useState('')
  const [showLabelModal, setShowLabelModal] = useState(false)
  const [serialInputs, setSerialInputs] = useState<Record<string, WholesaleSerialState>>({})
  const debounceRefs = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const [submitting, setSubmitting] = useState(false)
  const [submitErr, setSubmitErr]   = useState<string | null>(null)

  // If the order has a purchased label but no captured cost (older FedEx labels),
  // rate the shipment and backfill the Ship Cost field.
  useEffect(() => {
    if (!order.hasShippingLabel || order.actualShippingCost != null) return
    let cancelled = false
    fetch(`/api/wholesale/orders/${order.id}/shipping-label/recompute-cost`, { method: 'POST' })
      .then(r => r.json())
      .then(d => { if (!cancelled && d?.cost != null) setShipCost(prev => prev || Number(d.cost).toFixed(2)) })
      .catch(() => {})
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  // Created label sets (one per shipment; multi-box pieces grouped by shipmentId).
  interface LabelSet { shipmentId: string; carrier: string; serviceLabel: string; pieces: number; cost: number | null; currency: string; voided: boolean; createdAt: string }
  const [labelSets, setLabelSets] = useState<LabelSet[]>([])
  const [voidingSet, setVoidingSet] = useState<string | null>(null)

  const loadLabels = useCallback(async () => {
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/shipping-label`)
      const d = await res.json()
      const rows: WholesaleLabelRow[] = d.labels ?? []
      const groups = new Map<string, WholesaleLabelRow[]>()
      for (const r of rows) { const k = r.shipmentId || r.trackingNumber; const a = groups.get(k) ?? []; a.push(r); groups.set(k, a) }
      const sets: LabelSet[] = Array.from(groups.entries()).map(([shipmentId, arr]) => {
        const primary = arr[0]
        const isFedEx = FEDEX_LABEL_CODES.has(primary.serviceCode) || /fedex/i.test(primary.serviceLabel ?? '')
        const costRow = arr.find(x => x.shipmentCost != null)
        return {
          shipmentId, carrier: isFedEx ? 'FedEx' : 'UPS', serviceLabel: primary.serviceLabel ?? primary.serviceCode,
          pieces: arr.length, cost: costRow?.shipmentCost != null ? Number(costRow.shipmentCost) : null,
          currency: primary.currency ?? 'USD', voided: arr.every(x => x.voided), createdAt: primary.createdAt,
        }
      })
      sets.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      setLabelSets(sets)
    } catch { /* ignore */ }
  }, [order.id])

  useEffect(() => { loadLabels() }, [loadLabels])

  async function voidLabelSet(shipmentId: string) {
    if (!window.confirm('Void this entire shipment? For multi-box shipments this cancels ALL parcels — it is not possible to void individual boxes.')) return
    setVoidingSet(shipmentId)
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/shipping-label/void`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipmentId }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Void failed')
      toast.success(`Voided ${d.voided} label${d.voided !== 1 ? 's' : ''}`)
      if (tracking === shipmentId) { setCarrier(''); setTracking(''); setShipCost('') }
      loadLabels()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Void failed') }
    finally { setVoidingSet(null) }
  }

  async function printLabelSet(shipmentId: string) {
    if (!(await confirmReprint(order.id))) return
    try {
      const res = await fetch(`/api/wholesale/orders/${order.id}/shipping-label/print?shipmentId=${encodeURIComponent(shipmentId)}`)
      const d = await res.json()
      if (!res.ok || !d.labelData) { toast.error(d.error ?? 'Could not open labels'); return }
      const bytes = Uint8Array.from(atob(d.labelData), c => c.charCodeAt(0))
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
      const win = window.open(url, '_blank')
      if (!win) toast.error('Pop-up blocked — allow pop-ups and try again')
      else setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch { toast.error('Could not open labels') }
  }

  const serializableItems = order.items.filter(i => i.isSerializable)
  const totalSerializable = serializableItems.reduce((s, i) => s + i.quantityOrdered, 0)
  const assigned = order.serialAssignments?.length ?? 0
  const isPreSerialized = totalSerializable > 0 && assigned >= totalSerializable
  const needsSerials = serializableItems.length > 0 && !isPreSerialized

  useEffect(() => {
    if (isPreSerialized) return // no serial inputs needed
    const initial: Record<string, WholesaleSerialState> = {}
    for (const item of serializableItems) {
      for (let i = 0; i < item.quantityOrdered; i++) {
        const key = `${item.orderItemId}-${i}`
        initial[key] = { value: '', valid: null, message: '', checking: false }
      }
    }
    setSerialInputs(initial)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  const validateSerial = useCallback((key: string, sn: string, sku: string, immediate = false, gradeId?: string | null) => {
    if (!sn.trim()) {
      setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, valid: null, message: '', checking: false, serialId: undefined } }))
      return
    }
    setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], value: sn, checking: true, valid: null, message: '', serialId: undefined } }))
    if (debounceRefs.current[key]) clearTimeout(debounceRefs.current[key])
    const doValidate = async () => {
      try {
        let url = `/api/serials/validate?sn=${encodeURIComponent(sn.trim())}&sku=${encodeURIComponent(sku)}`
        if (gradeId) url += `&gradeId=${encodeURIComponent(gradeId)}`
        const res = await fetch(url)
        const data: { valid: boolean; reason?: string; detail?: string; location?: string; serialId?: string } = await res.json()
        setSerialInputs(prev => ({
          ...prev,
          [key]: {
            value: sn,
            valid: data.valid,
            message: data.valid ? (data.location ?? '✓ Valid') : (data.detail ?? 'Invalid'),
            checking: false,
            serialId: data.valid ? data.serialId : undefined,
          },
        }))
        if (immediate) {
          playTone(data.valid)
          if (!data.valid) {
            setTimeout(() => {
              setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false, serialId: undefined } }))
            }, 1500)
          }
        }
      } catch {
        setSerialInputs(prev => ({ ...prev, [key]: { ...prev[key], checking: false, valid: false, message: 'Validation error', serialId: undefined } }))
        if (immediate) {
          playTone(false)
          setTimeout(() => {
            setSerialInputs(prev => ({ ...prev, [key]: { value: '', valid: null, message: '', checking: false, serialId: undefined } }))
          }, 1500)
        }
      }
    }
    if (immediate) { doValidate() } else { debounceRefs.current[key] = setTimeout(doValidate, 350) }
  }, [])

  const allSerialsValid = (() => {
    if (isPreSerialized) return true
    if (!needsSerials) return true
    for (const item of serializableItems) {
      for (let i = 0; i < item.quantityOrdered; i++) {
        const key = `${item.orderItemId}-${i}`
        const state = serialInputs[key]
        if (!state || !state.valid || state.checking) return false
      }
    }
    return true
  })()

  const canSubmit = (pickup ? pickupNote.trim() : (carrier.trim() && tracking.trim())) && allSerialsValid

  async function handleShip() {
    if (!canSubmit) return
    setSubmitting(true); setSubmitErr(null)
    try {
      // Build serials only for all-at-once flow (not pre-serialized)
      const serials: { serialNumber: string; salesOrderItemId: string }[] = []
      if (!isPreSerialized) {
        for (const item of serializableItems) {
          for (let i = 0; i < item.quantityOrdered; i++) {
            const key = `${item.orderItemId}-${i}`
            const state = serialInputs[key]
            if (state?.valid && state.value.trim()) {
              serials.push({ serialNumber: state.value.trim(), salesOrderItemId: item.orderItemId })
            }
          }
        }
      }
      const res = await fetch(`/api/wholesale/orders/${order.id}/ship`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          pickup
            ? { pickup: true, note: pickupNote.trim(), ...(serials.length > 0 ? { serials } : {}) }
            : { carrier: carrier.trim(), tracking: tracking.trim(), ...(shipCost ? { shippingCost: parseFloat(shipCost) } : {}), ...(serials.length > 0 ? { serials } : {}) },
        ),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      onShipped()
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : 'Failed to ship order')
    } finally {
      setSubmitting(false)
    }
  }

  // Group pre-assigned serials by item for read-only display
  const preAssignedByItem = useMemo(() => {
    if (!isPreSerialized) return new Map<string, string[]>()
    const map = new Map<string, string[]>()
    for (const sa of (order.serialAssignments ?? [])) {
      const arr = map.get(sa.orderItemId) ?? []
      arr.push(sa.inventorySerial.serialNumber)
      map.set(sa.orderItemId, arr)
    }
    return map
  }, [isPreSerialized, order.serialAssignments])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Truck size={15} className="text-emerald-600" /> Ship Wholesale Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.wholesaleOrderNumber ?? order.amazonOrderId}</p>
            {order.wholesaleCustomerName && (
              <p className="text-xs text-gray-400 mt-0.5">{order.wholesaleCustomerName}</p>
            )}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Shipping method: Carrier vs Customer Pickup */}
          <div>
            <label className="block text-[10px] font-medium text-gray-600 mb-1">Shipping Method</label>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPickup(false)}
                className={clsx('flex-1 h-8 rounded border text-xs font-medium transition-colors',
                  !pickup ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50')}>
                Carrier Shipment
              </button>
              <button type="button" onClick={() => setPickup(true)}
                className={clsx('flex-1 h-8 rounded border text-xs font-medium transition-colors',
                  pickup ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-gray-600 border-gray-300 hover:bg-gray-50')}>
                Customer Pickup
              </button>
            </div>
          </div>

          {/* Carrier + Tracking + Ship Cost (disabled for pickup) */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Carrier {!pickup && <span className="text-red-500">*</span>}</label>
              <input
                type="text" disabled={pickup}
                value={pickup ? '' : carrier}
                onChange={e => setCarrier(e.target.value)}
                placeholder={pickup ? '—' : 'e.g. UPS, FedEx, USPS…'}
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
              />
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Tracking Number {!pickup && <span className="text-red-500">*</span>}</label>
              <input
                type="text" disabled={pickup}
                value={pickup ? '' : tracking}
                onChange={e => setTracking(e.target.value)}
                placeholder={pickup ? '—' : 'Tracking number…'}
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
              />
            </div>
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Ship Cost</label>
              <input
                type="number" step="0.01" min="0" disabled={pickup}
                value={pickup ? '' : shipCost}
                onChange={e => setShipCost(e.target.value)}
                placeholder={pickup ? '—' : '0.00'}
                className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
              />
            </div>
          </div>

          {/* Pickup note (required when Customer Pickup) */}
          {pickup && (
            <div>
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Pickup Note <span className="text-red-500">*</span></label>
              <textarea
                rows={2}
                value={pickupNote}
                onChange={e => setPickupNote(e.target.value)}
                placeholder="e.g. Picked up in person by John Doe on 11/11 — ID verified"
                className="w-full rounded border border-gray-300 px-2 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
              <p className="text-[10px] text-gray-400 mt-1">Saved to the order&apos;s internal notes. No carrier, tracking, or shipping cost is recorded.</p>
            </div>
          )}

          {/* Create a shipping label — auto-fills carrier/tracking/cost above */}
          {!pickup && (
            <button type="button" onClick={() => setShowLabelModal(true)}
              className="w-full inline-flex items-center justify-center gap-1.5 h-9 rounded-md border border-emerald-300 text-emerald-700 text-xs font-semibold hover:bg-emerald-50">
              <Truck size={14} /> Create Shipping Label (UPS / FedEx)
            </button>
          )}

          {/* Created labels — print or void (void cancels the whole multi-box shipment) */}
          {labelSets.length > 0 && (
            <div>
              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1.5">Created Labels</p>
              <div className="space-y-1.5">
                {labelSets.map(s => (
                  <div key={s.shipmentId} className={clsx('rounded-lg border px-3 py-2 text-xs', s.voided ? 'border-gray-200 bg-gray-50' : 'border-gray-200')}>
                    <div className="flex items-center justify-between gap-2">
                      <div className={clsx('min-w-0', s.voided && 'opacity-60')}>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-gray-800">{s.carrier}</span>
                          <span className="text-gray-300">·</span>
                          <span className="text-gray-600">{s.serviceLabel}</span>
                          <span className="text-gray-300">·</span>
                          <span className="text-gray-500">{s.pieces} box{s.pieces !== 1 ? 'es' : ''}</span>
                          {s.cost != null && <><span className="text-gray-300">·</span><span className="text-gray-500">${s.cost.toFixed(2)}</span></>}
                          {s.voided && <span className="inline-flex items-center gap-0.5 text-[10px] font-bold bg-red-100 text-red-700 px-1.5 py-0.5 rounded">VOIDED</span>}
                        </div>
                        <div className="font-mono text-gray-500 truncate">{s.shipmentId}</div>
                      </div>
                      {!s.voided && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button onClick={() => printLabelSet(s.shipmentId)} title="Print all boxes"
                            className="inline-flex items-center gap-1 h-7 px-2 rounded text-[11px] font-medium bg-blue-600 text-white hover:bg-blue-700"><Printer size={11} /> Print</button>
                          <button onClick={() => voidLabelSet(s.shipmentId)} disabled={voidingSet === s.shipmentId} title="Void the entire shipment"
                            className="inline-flex items-center gap-1 h-7 px-2 rounded text-[11px] font-medium border border-red-300 text-red-600 hover:bg-red-50 disabled:opacity-50">
                            {voidingSet === s.shipmentId ? <RefreshCcw size={11} className="animate-spin" /> : <XCircle size={11} />} Void
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Order Items */}
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">
              Order Items {isPreSerialized
                ? <span className="text-green-600 normal-case font-normal">(serials pre-assigned)</span>
                : needsSerials
                  ? <span className="text-amber-600 normal-case font-normal">(serial numbers required)</span>
                  : null}
            </p>
            <div className="space-y-3">
              {order.items.map(item => (
                <div key={item.id} className={clsx('rounded-lg border p-3 space-y-2', item.isSerializable ? 'border-gray-200' : 'border-gray-100 bg-gray-50/60')}>
                  <div className="flex items-start justify-between">
                    <div>
                      <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                      <span className="text-xs text-gray-400 ml-2">x{item.quantityOrdered}</span>
                      {item.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}
                      {item.title && <p className="text-[11px] text-gray-400 truncate leading-snug mt-0.5">{item.title}</p>}
                    </div>
                    {!item.isSerializable && <span className="text-[9px] text-gray-400 italic shrink-0">Not serializable</span>}
                  </div>
                  {item.isSerializable && isPreSerialized && (
                    <div className="space-y-0.5">
                      {(preAssignedByItem.get(item.orderItemId) ?? []).map((sn, i) => (
                        <div key={i} className="flex items-center gap-2 py-1 px-2 rounded bg-green-50 border border-green-200">
                          <CheckCircle2 size={11} className="text-green-500 shrink-0" />
                          <span className="font-mono text-xs text-gray-800">{sn}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {item.isSerializable && !isPreSerialized && (
                    <div className="space-y-1.5">
                      {/* Bulk paste area */}
                      <div className="mb-1">
                        <textarea
                          placeholder={`Paste up to ${item.quantityOrdered} serials (one per line)…`}
                          rows={2}
                          className="w-full rounded border border-dashed border-gray-300 px-2 py-1.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500 resize-none placeholder:text-gray-400"
                          onPaste={e => {
                            e.preventDefault()
                            const text = e.clipboardData.getData('text')
                            const lines = text.split(/[\n\r\t]+/).map(s => s.trim()).filter(Boolean)
                            const sku = item.sellerSku ?? ''
                            lines.slice(0, item.quantityOrdered).forEach((sn, i) => {
                              const key = `${item.orderItemId}-${i}`
                              validateSerial(key, sn, sku, true, item.gradeId)
                            })
                            ;(e.target as HTMLTextAreaElement).value = ''
                          }}
                          onChange={e => {
                            const text = e.target.value
                            if (!text.includes('\n') && !text.includes('\t')) return
                            const lines = text.split(/[\n\r\t]+/).map(s => s.trim()).filter(Boolean)
                            if (lines.length > 1) {
                              const sku = item.sellerSku ?? ''
                              lines.slice(0, item.quantityOrdered).forEach((sn, i) => {
                                const key = `${item.orderItemId}-${i}`
                                validateSerial(key, sn, sku, true, item.gradeId)
                              })
                              e.target.value = ''
                            }
                          }}
                        />
                      </div>
                      {Array.from({ length: item.quantityOrdered }, (_, i) => {
                        const key   = `${item.orderItemId}-${i}`
                        const state = serialInputs[key] ?? { value: '', valid: null, message: '', checking: false }
                        return (
                          <div key={key} className="flex items-center gap-2">
                            <span className="text-xs text-gray-400 w-4 shrink-0">#{i + 1}</span>
                            <input
                              type="text"
                              data-serial-key={key}
                              placeholder="Scan or enter serial…"
                              value={state.value}
                              onChange={e => validateSerial(key, e.target.value, item.sellerSku ?? '', false, item.gradeId)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  const val = (e.target as HTMLInputElement).value
                                  if (val.trim()) validateSerial(key, val, item.sellerSku ?? '', true, item.gradeId)
                                }
                              }}
                              className={clsx(
                                'flex-1 h-8 rounded border px-2 text-xs font-mono focus:outline-none focus:ring-1',
                                state.valid === true  ? 'border-green-400 bg-green-50 focus:ring-green-400' :
                                state.valid === false ? 'border-red-400   bg-red-50   focus:ring-red-400' :
                                'border-gray-300 focus:ring-emerald-500',
                              )}
                            />
                            <div className="w-5 shrink-0">
                              {state.checking && <RefreshCcw size={12} className="animate-spin text-gray-400" />}
                              {!state.checking && state.valid === true  && <CheckCircle2 size={14} className="text-green-500" />}
                              {!state.checking && state.valid === false && <AlertCircle  size={14} className="text-red-500" />}
                            </div>
                          </div>
                        )
                      })}
                      {Object.entries(serialInputs)
                        .filter(([k]) => k.startsWith(item.orderItemId))
                        .map(([k, s]) => s.message ? (
                          <p key={k} className={clsx('text-xs pl-6', s.valid ? 'text-green-600' : 'text-red-600')}>
                            {s.message}
                          </p>
                        ) : null)
                      }
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {submitErr && (
            <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs">
              <AlertCircle size={12} className="shrink-0 mt-0.5" />{submitErr}
            </div>
          )}
          {needsSerials && !allSerialsValid && (
            <p className="text-xs text-amber-700 flex items-center gap-1">
              <AlertCircle size={11} /> All serial numbers must be validated before shipping.
            </p>
          )}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleShip} disabled={submitting || !canSubmit}
              className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
              {submitting ? <><RefreshCcw size={12} className="animate-spin" /> Shipping…</> : <><Truck size={12} /> Mark as Shipped</>}
            </button>
          </div>
        </div>
      </div>

      {showLabelModal && (
        <WholesaleShippingLabelModal
          orderId={order.id}
          onClose={() => setShowLabelModal(false)}
          onCreated={(r) => {
            setCarrier(r.carrier || 'UPS')
            setTracking(r.trackingNumber)
            if (r.shipmentCost) setShipCost(parseFloat(r.shipmentCost).toFixed(2))
            loadLabels()
          }}
        />
      )}
    </div>
  )
}

// ─── Unserialize Modal ────────────────────────────────────────────────────────

function UnserializeModal({ order, onClose, onUnserialized }: {
  order: Order; onClose: () => void; onUnserialized: () => void
}) {
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const assignments = order.serialAssignments ?? []

  // Group serials by SKU
  const bySku = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const sa of assignments) {
      const item = order.items.find(i => i.id === sa.orderItemId)
      const sku = item?.sellerSku ?? 'Unknown'
      const arr = map.get(sku) ?? []
      arr.push(sa.inventorySerial.serialNumber)
      map.set(sku, arr)
    }
    return Array.from(map.entries())
  }, [assignments, order.items])

  async function handleUnserialize() {
    setSubmitting(true); setErr(null)
    try {
      const url = order.orderSource === 'wholesale'
        ? `/api/wholesale/orders/${order.id}/unserialize`
        : `/api/orders/${order.id}/unserialize`
      const res = await fetch(url, { method: 'DELETE' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to unserialize')
      onUnserialized()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to unserialize')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-[420px] max-h-[70vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-4 border-b">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Serial Assignments</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              {order.olmNumber != null ? `OLM-${order.olmNumber}` : order.amazonOrderId}
              <span className="ml-1 text-gray-400">· {assignments.length} serial{assignments.length !== 1 ? 's' : ''}</span>
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-3">
          {bySku.map(([sku, serials]) => (
            <div key={sku}>
              <p className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide mb-1">{sku}</p>
              <div className="space-y-0.5">
                {serials.map(sn => (
                  <div key={sn} className="flex items-center gap-2 py-1 px-2 rounded bg-gray-50">
                    <ScanLine size={11} className="text-indigo-400 shrink-0" />
                    <span className="font-mono text-xs text-gray-800">{sn}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {err && (
          <div className="px-5 py-2">
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-1.5">{err}</p>
          </div>
        )}

        <div className="px-5 py-3 border-t flex items-center justify-between gap-3">
          <button type="button" onClick={onClose}
            className="h-8 px-4 rounded-lg border border-gray-300 text-xs font-medium text-gray-600 hover:bg-gray-50">
            Close
          </button>
          <button type="button" onClick={handleUnserialize} disabled={submitting}
            className="h-8 px-4 rounded-lg bg-red-600 text-white text-xs font-semibold hover:bg-red-700 disabled:opacity-50 inline-flex items-center gap-1.5">
            <RotateCcw size={11} />
            {submitting ? 'Removing…' : 'Unserialize All'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Manual Ship Modal (2-step: serialize → carrier/tracking) ─────────────────

function ManualShipModal({ order, onClose, onShipped }: {
  order: Order; onClose: () => void; onShipped: () => void
}) {
  // One row per package: carrier + tracking # + its own cost.
  const [packages, setPackages] = useState<{ carrier: string; tracking: string; cost: string }[]>([
    { carrier: '', tracking: '', cost: '' },
  ])
  const [submitting, setSubmitting]     = useState(false)
  const [submitErr, setSubmitErr]       = useState<string | null>(null)

  const canSubmit = packages.every(p => p.carrier.trim() && p.tracking.trim())

  function updatePkg(idx: number, field: 'carrier' | 'tracking' | 'cost', value: string) {
    setPackages(prev => prev.map((p, i) => (i === idx ? { ...p, [field]: value } : p)))
  }
  function addPkg() {
    setPackages(prev => [...prev, { carrier: '', tracking: '', cost: '' }])
  }
  function removePkg(idx: number) {
    setPackages(prev => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)))
  }

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true); setSubmitErr(null)
    try {
      const res = await fetch(`/api/orders/${order.id}/manual-ship`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packages: packages.map(p => ({
            carrier: p.carrier.trim(),
            tracking: p.tracking.trim(),
            ...(p.cost.trim() ? { cost: parseFloat(p.cost) } : {}),
          })),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      onShipped()
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : 'Failed to mark as shipped')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Truck size={15} className="text-orange-600" /> Manual Ship
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">
              {order.olmNumber ? `OLM-${order.olmNumber}` : order.amazonOrderId}
            </p>
            {order.shipToName && <p className="text-xs text-gray-400 mt-0.5">{order.shipToName}</p>}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[10px] font-bold text-gray-400 uppercase tracking-wider">Packages / Tracking #s</label>
                  <button
                    type="button"
                    onClick={addPkg}
                    className="flex items-center gap-1 text-[11px] font-medium text-orange-600 hover:text-orange-700"
                  >
                    <Plus size={12} /> Add tracking #
                  </button>
                </div>
                <div className="space-y-2">
                  {packages.map((p, idx) => (
                    <div key={idx} className="flex items-end gap-2">
                      <div className="flex-1">
                        {idx === 0 && <label className="block text-[10px] font-medium text-gray-600 mb-1">Carrier <span className="text-red-500">*</span></label>}
                        <input
                          type="text"
                          value={p.carrier}
                          onChange={e => updatePkg(idx, 'carrier', e.target.value)}
                          placeholder="e.g. UPS, FedEx, USPS…"
                          className="w-full h-8 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-orange-500"
                        />
                      </div>
                      <div className="flex-1">
                        {idx === 0 && <label className="block text-[10px] font-medium text-gray-600 mb-1">Tracking # <span className="text-red-500">*</span></label>}
                        <input
                          type="text"
                          value={p.tracking}
                          onChange={e => updatePkg(idx, 'tracking', e.target.value)}
                          placeholder="Tracking number…"
                          className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-orange-500"
                        />
                      </div>
                      <div className="w-24">
                        {idx === 0 && <label className="block text-[10px] font-medium text-gray-600 mb-1">Cost</label>}
                        <div className="relative">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">$</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={p.cost}
                            onChange={e => updatePkg(idx, 'cost', e.target.value)}
                            placeholder="0.00"
                            className="w-full h-8 rounded border border-gray-300 pl-5 pr-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-orange-500"
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => removePkg(idx)}
                        disabled={packages.length <= 1}
                        title="Remove tracking #"
                        className="h-8 w-8 shrink-0 flex items-center justify-center rounded text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                <AlertTriangle size={13} className="shrink-0" />
                <span>This will only update the local system. No shipment details will be pushed to the marketplace.</span>
              </div>

              {/* Summary of items */}
              <div>
                <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Order Items</p>
                <div className="space-y-1">
                  {order.items.map(item => (
                    <div key={item.id} className="flex items-center justify-between text-xs px-2 py-1.5 rounded bg-gray-50 border border-gray-100">
                      <div className="flex items-start gap-2 min-w-0">
                        <div>
                          <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                          {item.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}
                        </div>
                        <span className="text-gray-400">×{item.quantityOrdered}</span>
                      </div>
                      {item.isSerializable && (
                        <span className="text-[9px] text-green-600 flex items-center gap-0.5 shrink-0">
                          <CheckCircle2 size={9} /> Serialized
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {submitErr && (
            <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs">
              <AlertCircle size={12} className="shrink-0 mt-0.5" />{submitErr}
            </div>
          )}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleSubmit} disabled={submitting || !canSubmit}
              className="px-3 py-1.5 text-xs bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50 flex items-center gap-1.5">
              {submitting ? <><RefreshCcw size={12} className="animate-spin" /> Marking Shipped…</> : <><Truck size={12} /> Mark as Shipped</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── BackMarket Serialize Modal ────────────────────────────────────────────────

function BmSerializeModal({ order, onClose, onSaved }: {
  order: Order
  onClose: () => void
  onSaved: (updatedItems: { orderItemId: string; serials: string[] }[]) => void
}) {
  // Initialize serial inputs from existing bmSerials or empty strings
  const [serialMap, setSerialMap] = useState<Record<string, string[]>>(() => {
    const m: Record<string, string[]> = {}
    for (const item of order.items) {
      const existing = item.bmSerials ?? []
      m[item.id] = Array.from({ length: item.quantityOrdered }, (_, i) => existing[i] ?? '')
    }
    return m
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const allFilled = order.items.every(item =>
    (serialMap[item.id] ?? []).every(s => s.trim().length > 0),
  )

  async function save() {
    setSaving(true); setError(null)
    try {
      const items = order.items.map(item => ({
        orderItemId: item.id,
        serials: serialMap[item.id] ?? [],
      }))
      const res = await fetch(`/api/orders/${order.id}/bm-serialize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.error ?? 'Failed to save'); return }
      onSaved(items)
      onClose()
    } catch (e) { setError(e instanceof Error ? e.message : 'Save failed') }
    finally { setSaving(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col max-h-[80vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="text-sm font-bold text-gray-900">Assign Serial Numbers</h3>
            <p className="text-[10px] text-gray-400 font-mono">{order.amazonOrderId}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {order.items.map(item => (
            <div key={item.id} className="space-y-2">
              <div className="flex items-center gap-2">
                {item.imageUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.imageUrl} alt="" className="w-8 h-8 rounded border object-cover shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-xs font-medium text-gray-800 truncate">{item.title ?? item.sellerSku ?? 'Unknown'}</p>
                  <p className="text-[10px] text-gray-400">SKU: {item.sellerSku ?? '—'} · Qty: {item.quantityOrdered}</p>
                </div>
              </div>
              {Array.from({ length: item.quantityOrdered }, (_, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="text-[10px] text-gray-400 w-14 shrink-0">
                    {item.quantityOrdered > 1 ? `Unit ${idx + 1}` : 'Serial'}
                  </span>
                  <input
                    type="text"
                    value={serialMap[item.id]?.[idx] ?? ''}
                    onChange={e => {
                      const val = e.target.value
                      setSerialMap(prev => {
                        const arr = [...(prev[item.id] ?? [])]
                        arr[idx] = val
                        return { ...prev, [item.id]: arr }
                      })
                    }}
                    placeholder="Enter IMEI / Serial #"
                    className="flex-1 h-7 px-2 text-xs border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-purple-500 focus:border-purple-500 font-mono"
                  />
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t shrink-0 bg-gray-50/50 rounded-b-xl">
          {error && <p className="text-[10px] text-red-600 mr-2 truncate">{error}</p>}
          <div className="flex items-center gap-2 ml-auto">
            <button onClick={onClose} className="h-8 px-3 rounded text-xs text-gray-600 hover:bg-gray-100">Cancel</button>
            <button
              onClick={save}
              disabled={saving || !allFilled}
              className="h-8 px-4 rounded text-xs font-medium bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save Serials'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── BackMarket Combined Ship Modal ────────────────────────────────────────────

function BmShipModal({ order, onClose, onShipped }: {
  order: Order; onClose: () => void; onShipped: () => void
}) {
  // Serial inputs per item
  const [serialMap, setSerialMap] = useState<Record<string, string[]>>(() => {
    const m: Record<string, string[]> = {}
    for (const item of order.items) {
      const existing = item.bmSerials ?? []
      m[item.id] = Array.from({ length: item.quantityOrdered }, (_, i) => existing[i] ?? '')
    }
    return m
  })

  const [carrier, setCarrier]           = useState('')
  const [tracking, setTracking]         = useState('')
  const [shippingCost, setShippingCost] = useState('')
  const [pushToBm, setPushToBm]         = useState(true)
  const [submitting, setSubmitting]     = useState(false)
  const [submitErr, setSubmitErr]       = useState<string | null>(null)

  const allSerialsFilled = order.items.every(item =>
    (serialMap[item.id] ?? []).every(s => s.trim().length > 0),
  )
  const canSubmit = allSerialsFilled && carrier.trim() && tracking.trim()

  async function handleSubmit() {
    if (!canSubmit) return
    setSubmitting(true); setSubmitErr(null)
    try {
      const assignments = order.items.map(item => ({
        orderItemId: item.id,
        serials: (serialMap[item.id] ?? []).map(s => s.trim()),
      }))

      if (pushToBm) {
        // Push to BackMarket: bm-ship handles serials + BM API + inventory
        const res = await fetch(`/api/orders/${order.id}/bm-ship`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            carrier: carrier.trim(),
            tracking: tracking.trim(),
            ...(shippingCost ? { shippingCost: parseFloat(shippingCost) } : {}),
            assignments,
          }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      } else {
        // Local only: manual-ship handles serial validation + inventory
        const manualAssignments = order.items.map(item => ({
          orderItemId: item.id,
          serialNumbers: (serialMap[item.id] ?? []).map(s => s.trim()),
        }))
        const res = await fetch(`/api/orders/${order.id}/manual-ship`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            carrier: carrier.trim(),
            tracking: tracking.trim(),
            ...(shippingCost ? { shippingCost: parseFloat(shippingCost) } : {}),
            assignments: manualAssignments,
          }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      }
      onShipped()
    } catch (e) {
      setSubmitErr(e instanceof Error ? e.message : 'Failed to ship')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Truck size={15} className="text-emerald-600" /> Ship BackMarket Order
            </h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">
              {order.olmNumber ? `OLM-${order.olmNumber}` : order.amazonOrderId}
              {order.amazonOrderId && order.olmNumber ? ` · ${order.amazonOrderId}` : ''}
            </p>
            {order.shipToName && <p className="text-xs text-gray-400 mt-0.5">{order.shipToName}</p>}
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Serial inputs per item */}
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Order Items</p>
            <div className="space-y-4">
              {order.items.map(item => (
                <div key={item.id} className="space-y-2">
                  <div className="flex items-center gap-2">
                    {item.imageUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.imageUrl} alt="" className="w-8 h-8 rounded border object-cover shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-800 truncate">{item.internalSku ?? item.sellerSku ?? item.title ?? 'Unknown'}</p>
                      <p className="text-[10px] text-gray-400">
                        {item.sellerSku ? `SKU: ${item.sellerSku}` : ''}
                        {item.mappedGradeName ? ` · ${item.mappedGradeName}` : ''}
                        {` · Qty: ${item.quantityOrdered}`}
                      </p>
                    </div>
                  </div>
                  {Array.from({ length: item.quantityOrdered }, (_, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <span className="text-[10px] text-gray-400 w-14 shrink-0">
                        {item.quantityOrdered > 1 ? `Unit ${idx + 1}` : 'Serial'}
                      </span>
                      <input
                        type="text"
                        value={serialMap[item.id]?.[idx] ?? ''}
                        onChange={e => {
                          const val = e.target.value
                          setSerialMap(prev => {
                            const arr = [...(prev[item.id] ?? [])]
                            arr[idx] = val
                            return { ...prev, [item.id]: arr }
                          })
                        }}
                        placeholder="Enter IMEI / Serial #"
                        className="flex-1 h-7 px-2 text-xs border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 font-mono"
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* Shipping details */}
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Shipping Details</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-medium text-gray-600 mb-1">Carrier <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={carrier}
                  onChange={e => setCarrier(e.target.value)}
                  placeholder="e.g. UPS, FedEx, USPS…"
                  className="w-full h-8 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-medium text-gray-600 mb-1">Tracking Number <span className="text-red-500">*</span></label>
                <input
                  type="text"
                  value={tracking}
                  onChange={e => setTracking(e.target.value)}
                  placeholder="Tracking number…"
                  className="w-full h-8 rounded border border-gray-300 px-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>
            <div className="w-1/2 mt-3">
              <label className="block text-[10px] font-medium text-gray-600 mb-1">Shipping Cost</label>
              <div className="relative">
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">$</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={shippingCost}
                  onChange={e => setShippingCost(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-8 rounded border border-gray-300 pl-5 pr-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>
          </div>

          {/* BM fulfillment checkbox */}
          <label className={clsx(
            'flex items-start gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors',
            pushToBm
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-amber-50 border-amber-200 text-amber-800',
          )}>
            <input
              type="checkbox"
              checked={pushToBm}
              onChange={e => setPushToBm(e.target.checked)}
              className="mt-0.5 accent-emerald-600"
            />
            <div>
              <span className="font-medium">Send Fulfillment Payload to Back Market</span>
              <p className="text-[10px] mt-0.5 opacity-75">
                {pushToBm
                  ? 'Tracking + serials will be pushed to Back Market.'
                  : 'Local only — no data will be sent to Back Market.'}
              </p>
            </div>
          </label>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t shrink-0 space-y-2 bg-gray-50/50 rounded-b-xl">
          {submitErr && (
            <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs">
              <AlertCircle size={12} className="shrink-0 mt-0.5" />{submitErr}
            </div>
          )}
          <div className="flex gap-2 justify-end">
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
            <button onClick={handleSubmit} disabled={submitting || !canSubmit}
              className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
              {submitting ? <><RefreshCcw size={12} className="animate-spin" /> Shipping…</> : <><Truck size={12} /> Ship Order</>}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── BM Retransmit Button ──────────────────────────────────────────────────────

function BmRetransmitButton({ orderId }: { orderId: string }) {
  const [sending, setSending] = useState(false)
  const [result, setResult]   = useState<'ok' | 'err' | null>(null)
  const [errMsg, setErrMsg]   = useState<string | null>(null)

  async function handleRetransmit() {
    setSending(true); setResult(null); setErrMsg(null)
    try {
      const res = await fetch(`/api/orders/${orderId}/bm-ship`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed')
      setResult('ok')
    } catch (e) {
      setResult('err')
      setErrMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      {result === 'ok' && <span className="text-[10px] text-green-600 font-medium">Sent!</span>}
      {result === 'err' && <span className="text-[10px] text-red-600 font-medium" title={errMsg ?? undefined}>{errMsg || 'Failed'}</span>}
      <button onClick={handleRetransmit} disabled={sending}
        className="inline-flex items-center gap-1 h-6 px-2.5 rounded text-[10px] font-medium border border-gray-200 text-gray-500 hover:border-emerald-500 hover:text-emerald-600 disabled:opacity-40 transition-colors bg-white">
        {sending ? <><RefreshCcw size={9} className="animate-spin" /> Sending…</> : <><RefreshCcw size={9} /> Re-send to Back Market</>}
      </button>
    </div>
  )
}

// ─── Order Detail Modal ────────────────────────────────────────────────────────

const WORKFLOW_BADGE: Record<string, string> = {
  PENDING:               'bg-yellow-100 text-yellow-800 border border-yellow-200',
  PROCESSING:            'bg-blue-100 text-blue-800 border border-blue-200',
  AWAITING_VERIFICATION: 'bg-purple-100 text-purple-800 border border-purple-200',
  SHIPPED:               'bg-green-100 text-green-800 border border-green-200',
  CANCELLED:             'bg-red-100 text-red-800 border border-red-200',
}
const WORKFLOW_LABEL: Record<string, string> = {
  PENDING:               'Pending',
  PROCESSING:            'Unshipped',
  AWAITING_VERIFICATION: 'Awaiting Verification',
  SHIPPED:               'Shipped',
  CANCELLED:             'Cancelled',
}
const AMAZON_BADGE: Record<string, string> = {
  Pending:          'bg-yellow-50 text-yellow-700 border border-yellow-200',
  Unshipped:        'bg-orange-50 text-orange-700 border border-orange-200',
  PartiallyShipped: 'bg-amber-50 text-amber-700 border border-amber-200',
  Shipped:          'bg-green-50 text-green-700 border border-green-200',
  Canceled:         'bg-gray-100 text-gray-500 border border-gray-200',
}
const FULFILLMENT_LABEL: Record<string, string> = {
  MFN: 'Merchant (MFN)',
  AFN: 'Amazon FBA',
}

function SectionCard({ title, icon, children, action }: {
  title: string; icon?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode
}) {
  return (
    <div className="rounded-lg border border-gray-200 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 py-2 bg-gray-50 border-b border-gray-200">
        <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-wider flex items-center gap-1.5">
          {icon}{title}
        </h3>
        {action}
      </div>
      <div className="px-4 py-3">{children}</div>
    </div>
  )
}

type ShipToPatch = {
  shipToName: string | null; shipToAddress1: string | null; shipToAddress2: string | null
  shipToCity: string | null; shipToState: string | null; shipToPostal: string | null
  shipToCountry: string | null; shipToPhone: string | null
}

function OrderDetailModal({
  order, onClose, onSkuChanged, onOpenLabels, onAddressUpdated,
}: {
  order: Order
  onClose: () => void
  onSkuChanged?: (itemId: string, patch: { sellerSku: string | null; title: string | null; gradeId: string | null; internalSku: string | null; mappedGradeName: string | null }) => void
  /** Opens the shipping-labels (upload / Nori retrieve) modal for this order. */
  onOpenLabels?: () => void
  /** Pushes a freshly-synced ship-to address back up so the grid (and reopening the modal) keep it. */
  onAddressUpdated?: (patch: ShipToPatch) => void
}) {
  const [addr, setAddr] = useState({
    shipToName: order.shipToName, shipToAddress1: order.shipToAddress1,
    shipToAddress2: order.shipToAddress2, shipToCity: order.shipToCity,
    shipToState: order.shipToState, shipToPostal: order.shipToPostal,
    shipToCountry: order.shipToCountry, shipToPhone: order.shipToPhone,
  })
  const [syncingSS, setSyncingSS] = useState(false)
  const [syncMsg, setSyncMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null)
  const [showMessageBuyer, setShowMessageBuyer] = useState(false)

  // Local items state (so SKU edits are reflected instantly in the modal)
  const [localItems, setLocalItems] = useState(order.items)
  const [editingSkuItemId, setEditingSkuItemId] = useState<string | null>(null)
  const [editingSkuValue, setEditingSkuValue]   = useState('')

  // Pending SKU changes — staged locally, committed only when user clicks Save
  type PendingSkuChange = { newSku: string | null; newTitle: string | null; originalSku: string | null; originalTitle: string | null; gradeId: string | null }
  const [pendingSkuChanges, setPendingSkuChanges] = useState<Map<string, PendingSkuChange>>(() => new Map())
  const [savingSkuChanges, setSavingSkuChanges]   = useState(false)

  // SKU autocomplete
  type SkuSuggestion = { sku: string; description: string }
  const [skuSuggestions, setSkuSuggestions]     = useState<SkuSuggestion[]>([])
  const [skuSuggestIdx, setSkuSuggestIdx]       = useState(-1)
  const skuDebounceRef                          = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Grade selection — shown after picking a SKU
  type GradeOption = { id: string; grade: string; description: string | null }
  const [grades, setGrades]               = useState<GradeOption[]>([])
  const [gradePickItemId, setGradePickItemId] = useState<string | null>(null) // which item is showing grade picker
  useEffect(() => {
    if (order.workflowStatus !== 'PENDING') return
    fetch('/api/grades').then(r => r.ok ? r.json() : { data: [] }).then((d: { data: GradeOption[] }) => setGrades(d.data ?? [])).catch(() => {})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function fetchSkuSuggestions(query: string) {
    if (skuDebounceRef.current) clearTimeout(skuDebounceRef.current)
    if (!query.trim()) { setSkuSuggestions([]); return }
    skuDebounceRef.current = setTimeout(() => {
      fetch(`/api/products?search=${encodeURIComponent(query)}`)
        .then(r => r.ok ? r.json() : { data: [] })
        .then((d: { data: SkuSuggestion[] }) => {
          setSkuSuggestions((d.data ?? []).slice(0, 8))
          setSkuSuggestIdx(-1)
        })
        .catch(() => {})
    }, 200)
  }

  // Stage the picked suggestion locally — does NOT call the API
  function pickSkuSuggestion(s: SkuSuggestion) {
    if (!editingSkuItemId) return
    const itemId = editingSkuItemId
    const original = localItems.find(i => i.id === itemId)
    setPendingSkuChanges(prev => {
      const next = new Map(prev)
      next.set(itemId, {
        newSku:       s.sku,
        newTitle:     s.description || null,
        originalSku:  original?.sellerSku ?? null,
        originalTitle: original?.title ?? null,
        gradeId:      null,
      })
      return next
    })
    setLocalItems(prev => prev.map(i => i.id === itemId
      ? { ...i, sellerSku: s.sku, title: s.description || i.title }
      : i))
    setEditingSkuValue(s.sku)
    setSkuSuggestions([])
    setSkuSuggestIdx(-1)
    setEditingSkuItemId(null)
    // Show grade picker for this item
    if (grades.length > 0) setGradePickItemId(itemId)
  }

  const isPendingOrder = order.workflowStatus === 'PENDING'

  // Commit all staged SKU changes to the DB, then close
  async function saveAllPendingChanges() {
    setSavingSkuChanges(true)
    for (const [itemId, change] of Array.from(pendingSkuChanges.entries())) {
      try {
        const res = await fetch(`/api/orders/items/${itemId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sellerSku: change.newSku, gradeId: change.gradeId }),
        })
        if (res.ok) {
          const data = await res.json() as { id: string; sellerSku: string | null; title: string | null; gradeId: string | null; internalSku: string | null; mappedGradeName: string | null }
          onSkuChanged?.(itemId, data)
        }
      } catch { /* ignore */ }
    }
    setSavingSkuChanges(false)
    setPendingSkuChanges(new Map())
    onClose()
  }

  // Discard staged changes and close
  function handleClose() {
    if (pendingSkuChanges.size > 0) {
      setLocalItems(prev => prev.map(i => {
        const pending = pendingSkuChanges.get(i.id)
        return pending ? { ...i, sellerSku: pending.originalSku, title: pending.originalTitle } : i
      }))
    }
    onClose()
  }

  async function syncFromShipStation() {
    setSyncingSS(true); setSyncMsg(null)
    try {
      const res = await fetch(`/api/orders/${order.id}/sync-buyer-info`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Sync failed')
      const next: ShipToPatch = {
        shipToName: data.shipTo.shipToName ?? null, shipToAddress1: data.shipTo.shipToAddress1 ?? null,
        shipToAddress2: data.shipTo.shipToAddress2 ?? null, shipToCity: data.shipTo.shipToCity ?? null,
        shipToState: data.shipTo.shipToState ?? null, shipToPostal: data.shipTo.shipToPostal ?? null,
        shipToCountry: data.shipTo.shipToCountry ?? null, shipToPhone: data.shipTo.shipToPhone ?? null,
      }
      setAddr(next)
      onAddressUpdated?.(next) // keep the grid + a reopened modal in sync
      setSyncMsg({ type: 'ok', text: 'Buyer info updated from ShipStation.' })
    } catch (e) {
      setSyncMsg({ type: 'err', text: e instanceof Error ? e.message : 'Sync failed' })
    } finally { setSyncingSS(false) }
  }

  // ── Derived values ──────────────────────────────────────────────────────────
  const itemsSubtotal = order.items.reduce((s, i) => {
    // itemPrice is the line total (all units) — sum directly, no × qty.
    return s + (i.itemPrice ? parseFloat(i.itemPrice) : 0)
  }, 0)
  const taxSubtotal = order.items.reduce((s, i) => {
    return s + (i.itemTax ? parseFloat(i.itemTax) : 0)
  }, 0)
  const shippingSubtotal = order.items.reduce((s, i) => {
    return s + (i.shippingPrice ? parseFloat(i.shippingPrice) : 0)
  }, 0)
  const orderTotalNum = order.orderTotal
    ? parseFloat(order.orderTotal)
    : itemsSubtotal + taxSubtotal + shippingSubtotal

  const addressLines = [
    addr.shipToAddress1, addr.shipToAddress2,
    [addr.shipToCity, addr.shipToState, addr.shipToPostal].filter(Boolean).join(', '),
    addr.shipToCountry,
  ].filter(Boolean) as string[]

  const hasAddress = addressLines.length > 0 || !!addr.shipToName

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col">

        {/* ── Header ─────────────────────────────────────────────────────────── */}
        <div className="flex items-center gap-4 px-6 py-3.5 border-b bg-white shrink-0 rounded-t-xl">
          {/* Marketplace logo */}
          {order.orderSource === 'backmarket' ? (
            <div className="shrink-0 w-9 h-9 rounded-lg bg-black flex items-center justify-center text-white">
              <BackMarketIcon size={24} />
            </div>
          ) : (
            <div className="shrink-0 w-9 h-9 rounded-lg bg-[#232F3E] flex items-center justify-center">
              <svg width="18" height="18" viewBox="0 0 32 32" fill="none">
                <path d="M4 20c7 5 17 5 24 0" stroke="#FF9900" strokeWidth="2.5" strokeLinecap="round"/>
                <path d="M22 17l4 3-4 3" stroke="#FF9900" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                <text x="3" y="13" fontFamily="Arial" fontWeight="900" fontSize="10" fill="white" letterSpacing="-0.5">amazon</text>
              </svg>
            </div>
          )}

          {/* Order identity */}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-medium text-gray-400 uppercase tracking-wide">Order Number</span>
              {order.isPrime && <PrimeBadge />}
              <a
                href={order.orderSource === 'backmarket'
                  ? `https://www.backmarket.com/dashboard/sales/orders/${order.amazonOrderId}`
                  : `https://sellercentral.amazon.com/orders-v3/order/${order.amazonOrderId}`}
                target="_blank" rel="noopener noreferrer"
                className="font-mono text-base font-bold text-amazon-blue hover:underline flex items-center gap-1"
              >
                {order.amazonOrderId} <ExternalLink size={11} className="text-gray-400" />
              </a>
              {order.olmNumber != null && (
                <span className="font-mono text-xs text-gray-500 bg-gray-100 border border-gray-200 px-1.5 py-0.5 rounded">
                  OLM-{order.olmNumber}
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 mt-0.5">
              <span className="text-xs text-gray-500">Store: <strong className="text-gray-700">{order.orderSource === 'backmarket' ? 'Back Market' : 'Amazon'}</strong></span>
              <span className="text-gray-300">|</span>
              <span className="text-xs text-gray-500">Status:</span>
              <span className={clsx('inline-flex items-center px-1.5 py-px rounded text-[10px] font-semibold',
                WORKFLOW_BADGE[order.workflowStatus] ?? 'bg-gray-100 text-gray-600 border border-gray-200')}>
                {WORKFLOW_LABEL[order.workflowStatus] ?? order.workflowStatus}
              </span>
              <span className={clsx('inline-flex items-center px-1.5 py-px rounded text-[10px] font-medium',
                AMAZON_BADGE[order.orderStatus] ?? 'bg-gray-100 text-gray-500 border border-gray-200')}>
                {order.orderStatus}
              </span>
              {order.isBuyerRequestedCancel && (
                <span className="inline-flex items-center gap-1 px-1.5 py-px rounded text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-300">
                  <AlertTriangle size={9} /> Buyer Cancel Request
                </span>
              )}
            </div>
          </div>

          {onOpenLabels && canHaveUploadedLabels(order) && (
            <button onClick={onOpenLabels}
              title="Shipping labels — retrieve from Amazon (Nori) or upload Buy Shipping labels"
              className="shrink-0 inline-flex items-center gap-1.5 h-7 px-3 rounded-md text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors">
              <Upload size={12} /> Labels
              {(order._count?.labelUploads ?? 0) > 0 && (
                <span className="tabular-nums">{order._count?.labelUploads}/{order.items.reduce((s, i) => s + i.quantityOrdered, 0)}</span>
              )}
            </button>
          )}

          <button onClick={handleClose} className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-colors">
            <X size={16} />
          </button>
        </div>

        {/* ── Body ───────────────────────────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto">
          <div className="flex gap-0 h-full">

            {/* ── Left sidebar: ORDER DETAILS ── */}
            <div className="w-56 shrink-0 border-r border-gray-200 px-4 py-4 space-y-1.5 bg-gray-50/50">
              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-3">Order Details</p>

              {[
                { label: 'Order Date',    value: fmtDate(order.purchaseDate) },
                { label: 'Last Updated',  value: fmtDate(order.lastUpdateDate) },
                { label: 'Selling Channel', value: order.fulfillmentChannel ? (FULFILLMENT_LABEL[order.fulfillmentChannel] ?? order.fulfillmentChannel) : null },
                { label: 'Service Level', value: order.shipmentServiceLevel },
                { label: 'Items Unshipped', value: String(order.numberOfItemsUnshipped) },
                { label: 'Processed',     value: order.processedAt ? fmtDate(order.processedAt) : null },
                { label: 'Last Synced',   value: fmtDate(order.lastSyncedAt) },
              ].filter(r => r.value != null).map(row => (
                <div key={row.label}>
                  <p className="text-[10px] text-gray-400 leading-none mb-0.5">{row.label}</p>
                  <p className="text-xs font-medium text-gray-800 leading-snug">{row.value}</p>
                </div>
              ))}

              {/* Order total block */}
              <div className="pt-3 mt-3 border-t border-gray-200">
                <p className="text-[10px] text-gray-400 leading-none mb-0.5">Items Subtotal</p>
                <p className="text-xs font-medium text-gray-700">{fmt(String(itemsSubtotal), order.currency)}</p>
              </div>
              {taxSubtotal > 0 && (
                <div>
                  <p className="text-[10px] text-gray-400 leading-none mb-0.5">Tax</p>
                  <p className="text-xs font-medium text-gray-700">{fmt(String(taxSubtotal), order.currency)}</p>
                </div>
              )}
              {shippingSubtotal > 0 && (
                <div>
                  <p className="text-[10px] text-gray-400 leading-none mb-0.5">Shipping</p>
                  <p className="text-xs font-medium text-gray-700">{fmt(String(shippingSubtotal), order.currency)}</p>
                </div>
              )}
              <div className="pt-2 border-t border-gray-200">
                <p className="text-[10px] text-gray-400 leading-none mb-0.5">Order Total</p>
                <p className="text-sm font-bold text-gray-900">{fmt(String(orderTotalNum), order.currency)}</p>
              </div>

              {/* Buyer cancel reason */}
              {order.isBuyerRequestedCancel && (
                <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                  <p className="text-[10px] font-bold text-amber-700 uppercase tracking-wide flex items-center gap-1 mb-1">
                    <AlertTriangle size={9} /> Cancel Request
                  </p>
                  <p className="text-[11px] text-amber-800">
                    {order.buyerCancelReason ?? 'Buyer requested cancellation'}
                  </p>
                </div>
              )}
            </div>

            {/* ── Main content ── */}
            <div className="flex-1 min-w-0 px-5 py-4 space-y-4 overflow-y-auto">

              {/* RECIPIENT INFO */}
              <SectionCard
                title="Recipient Info"
                icon={<MapPin size={11} />}
                action={
                  <button type="button" onClick={syncFromShipStation} disabled={syncingSS}
                    className="inline-flex items-center gap-1 h-6 px-2.5 rounded text-[10px] font-medium border border-gray-200 text-gray-500 hover:border-amazon-blue hover:text-amazon-blue disabled:opacity-40 transition-colors bg-white">
                    {syncingSS ? <><RefreshCcw size={9} className="animate-spin" /> Syncing…</> : <><RefreshCcw size={9} /> Sync from ShipStation</>}
                  </button>
                }
              >
                {syncMsg && (
                  <div className={clsx('mb-3 flex items-start gap-1.5 rounded px-2.5 py-1.5 text-xs',
                    syncMsg.type === 'ok' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200')}>
                    {syncMsg.type === 'ok' ? <CheckCircle2 size={11} className="shrink-0 mt-px" /> : <AlertCircle size={11} className="shrink-0 mt-px" />}
                    {syncMsg.text}
                    <button onClick={() => setSyncMsg(null)} className="ml-auto opacity-60 hover:opacity-100"><X size={10} /></button>
                  </div>
                )}
                <div className="flex gap-6">
                  {/* Ship-to house icon + address */}
                  <div className="flex gap-3 flex-1">
                    <div className="shrink-0 w-8 h-8 rounded bg-gray-100 flex items-center justify-center text-gray-400 mt-0.5">
                      <MapPin size={14} />
                    </div>
                    <div>
                      {hasAddress ? (
                        <div className="space-y-px">
                          {addr.shipToName && <p className="text-sm font-semibold text-gray-900">{addr.shipToName}</p>}
                          {addressLines.map((line, i) => <p key={i} className="text-sm text-gray-600">{line}</p>)}
                          {addr.shipToPhone && (
                            <p className="text-xs text-gray-500 pt-1 flex items-center gap-1.5">
                              <Phone size={10} /> {addr.shipToPhone}
                            </p>
                          )}
                        </div>
                      ) : (
                        <p className="text-sm text-gray-400 italic">No address on file — sync from ShipStation to populate</p>
                      )}
                    </div>
                  </div>
                </div>
              </SectionCard>

              {/* Message the buyer (Amazon orders) */}
              {order.orderSource === 'amazon' && order.amazonOrderId && (
                <button
                  onClick={() => setShowMessageBuyer(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amazon-blue text-amazon-blue bg-white text-xs font-semibold px-3 py-1.5 hover:bg-blue-50">
                  <MessageSquare size={14} /> Message Buyer
                </button>
              )}
              {showMessageBuyer && (
                <CsBetaNewOutboundModal initialOrderId={order.amazonOrderId} onClose={() => setShowMessageBuyer(false)} />
              )}

              {/* CUSTOMER SERVICE — expandable Maximus back-and-forth */}
              <OrderCsThread orderId={order.id} amazonOrderId={order.amazonOrderId} />

              {/* ITEMS ORDERED */}
              <SectionCard title={`Items Ordered (${order.items.length})`} icon={<Package size={11} />}>
                <div className="-mx-4 -mt-3">
                  <table className="min-w-full text-xs">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-200">
                        <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap">
                          SKU {isPendingOrder && <span className="ml-1 text-[9px] font-normal text-indigo-500 normal-case">(click to edit — must pick from list)</span>}
                        </th>
                        <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">Item</th>
                        <th className="px-4 py-2 text-right font-semibold text-gray-500 uppercase tracking-wide">Price</th>
                        <th className="px-4 py-2 text-right font-semibold text-gray-500 uppercase tracking-wide">Qty</th>
                        <th className="px-4 py-2 text-right font-semibold text-gray-500 uppercase tracking-wide">Ext. Price</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {localItems.map(item => {
                        // itemPrice is the LINE TOTAL (all units). Ext = line total; unit Price = total / qty.
                        const lineTotal = item.itemPrice ? parseFloat(item.itemPrice) : 0
                        const unitPrice = lineTotal / (item.quantityOrdered || 1)
                        const isEditingSku = editingSkuItemId === item.id
                        return (
                          <tr key={item.id} className="hover:bg-gray-50/60">
                            {/* SKU cell — editable on pending orders */}
                            <td className="px-4 py-2.5 whitespace-nowrap align-top">
                              {isPendingOrder && isEditingSku ? (
                                <div className="relative">
                                  <input
                                    autoFocus
                                    type="text"
                                    value={editingSkuValue}
                                    onChange={e => { setEditingSkuValue(e.target.value); fetchSkuSuggestions(e.target.value) }}
                                    onKeyDown={e => {
                                      if (e.key === 'ArrowDown') { e.preventDefault(); setSkuSuggestIdx(i => Math.min(i + 1, skuSuggestions.length - 1)) }
                                      if (e.key === 'ArrowUp')   { e.preventDefault(); setSkuSuggestIdx(i => Math.max(i - 1, -1)) }
                                      if (e.key === 'Enter') {
                                        e.preventDefault()
                                        if (skuSuggestIdx >= 0 && skuSuggestions[skuSuggestIdx]) {
                                          pickSkuSuggestion(skuSuggestions[skuSuggestIdx])
                                        } else {
                                          // Must pick from list — discard free-form text
                                          setEditingSkuItemId(null)
                                          setSkuSuggestions([])
                                        }
                                      }
                                      if (e.key === 'Escape') { setEditingSkuItemId(null); setSkuSuggestions([]) }
                                    }}
                                    onBlur={() => { setTimeout(() => { setSkuSuggestions([]); setEditingSkuItemId(null) }, 150) }}
                                    className="font-mono text-[11px] border border-indigo-300 rounded px-2 py-1 w-52 focus:outline-none focus:ring-1 focus:ring-indigo-400"
                                    placeholder="Search and select SKU…"
                                  />
                                  {skuSuggestions.length > 0 && (
                                    <ul className="absolute z-50 top-full left-0 mt-1 w-80 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                                      {skuSuggestions.map((s, i) => (
                                        <li
                                          key={s.sku}
                                          onMouseDown={e => { e.preventDefault(); pickSkuSuggestion(s) }}
                                          className={clsx(
                                            'flex flex-col px-3 py-2 cursor-pointer text-xs',
                                            i === skuSuggestIdx ? 'bg-indigo-50' : 'hover:bg-gray-50',
                                          )}
                                        >
                                          <span className="font-mono font-semibold text-gray-900">{s.sku}</span>
                                          {s.description && <span className="text-gray-400 truncate">{s.description}</span>}
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                  <p className="text-[9px] text-gray-400 mt-1">Select from the list — free text not accepted</p>
                                </div>
                              ) : (
                                <div>
                                  <button
                                    onClick={isPendingOrder ? () => { setEditingSkuItemId(item.id); setEditingSkuValue(item.sellerSku ?? '') } : undefined}
                                    className={clsx(
                                      'text-[13px] font-semibold text-gray-900 leading-tight text-left',
                                      isPendingOrder && 'group inline-flex items-center gap-1.5 hover:text-indigo-600 cursor-pointer',
                                    )}
                                  >
                                    {item.internalSku ?? item.sellerSku ?? <span className="text-gray-400 italic">—</span>}
                                    {isPendingOrder && <Pencil size={10} className="shrink-0 text-gray-300 group-hover:text-indigo-400 transition-colors" />}
                                    {/* Amber dot = unsaved staged change */}
                                    {pendingSkuChanges.has(item.id) && (
                                      <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Unsaved change — click Save Changes to apply" />
                                    )}
                                  </button>
                                  {/* Grade badge from pending change or MSKU mapping */}
                                  {pendingSkuChanges.get(item.id)?.gradeId ? (
                                    <span className="block mt-0.5"><GradeBadge grade={grades.find(g => g.id === pendingSkuChanges.get(item.id)?.gradeId)?.grade ?? ''} size="xs" /></span>
                                  ) : item.mappedGradeName ? (
                                    <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>
                                  ) : null}
                                  {/* Show marketplace SKU underneath when internal SKU differs */}
                                  {item.internalSku && item.sellerSku && item.internalSku !== item.sellerSku && (
                                    <span className="block text-[10px] text-gray-400 mt-0.5 tracking-wide">{item.sellerSku}</span>
                                  )}
                                </div>
                              )}
                              {/* Grade picker dropdown — shown after picking a SKU */}
                              {isPendingOrder && gradePickItemId === item.id && grades.length > 0 && (
                                <div className="mt-1.5">
                                  <label className="text-[9px] font-medium text-gray-500 uppercase tracking-wide">Grade</label>
                                  <select
                                    autoFocus
                                    className="mt-0.5 block w-full text-[11px] border border-purple-300 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-purple-400 bg-white"
                                    value={pendingSkuChanges.get(item.id)?.gradeId ?? ''}
                                    onChange={e => {
                                      const gId = e.target.value || null
                                      setPendingSkuChanges(prev => {
                                        const next = new Map(prev)
                                        const existing = next.get(item.id)
                                        if (existing) next.set(item.id, { ...existing, gradeId: gId })
                                        return next
                                      })
                                      setGradePickItemId(null)
                                    }}
                                    onBlur={() => setGradePickItemId(null)}
                                  >
                                    <option value="">No grade</option>
                                    {grades.map(g => <option key={g.id} value={g.id}>{g.grade}{g.description ? ` — ${g.description}` : ''}</option>)}
                                  </select>
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-2.5 align-top">
                              <div className="flex items-start gap-2">
                                {item.imageUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={item.imageUrl}
                                    alt={item.sellerSku ?? 'Product'}
                                    width={44}
                                    height={44}
                                    className="rounded border border-gray-200 object-contain bg-gray-50 shrink-0"
                                    onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                                  />
                                ) : item.asin ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={`/api/asin-image?asin=${item.asin}`}
                                    alt={item.sellerSku ?? 'Product'}
                                    width={44}
                                    height={44}
                                    className="rounded border border-gray-200 object-contain bg-gray-50 shrink-0"
                                    onError={e => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                                  />
                                ) : (
                                  <div className="w-[44px] h-[44px] rounded border border-gray-200 bg-gray-100 shrink-0 flex items-center justify-center">
                                    <Package size={16} className="text-gray-300" />
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="text-[11px] text-gray-400 leading-snug line-clamp-2">{item.title ?? <span className="text-gray-400 italic">—</span>}</p>
                                  {item.asin && <p className="text-[10px] text-gray-400 mt-0.5 tracking-wide">{item.asin}</p>}
                                  {item.quantityShipped > 0 && (
                                    <p className="text-[10px] text-gray-400 mt-0.5">{item.quantityShipped} shipped</p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-gray-700 whitespace-nowrap align-top">
                              {item.itemPrice ? fmt(String(unitPrice), order.currency) : '—'}
                            </td>
                            <td className="px-4 py-2.5 text-right tabular-nums align-top font-semibold text-gray-900">{item.quantityOrdered}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums font-semibold text-gray-900 whitespace-nowrap align-top">
                              {lineTotal > 0 ? fmt(String(lineTotal), order.currency) : '—'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>

                  {/* Totals block */}
                  <div className="border-t border-gray-200 px-4 pt-2 pb-1">
                    <div className="flex justify-end">
                      <dl className="space-y-1 text-xs w-56">
                        <div className="flex justify-between gap-6">
                          <dt className="text-gray-500">Sub total:</dt>
                          <dd className="tabular-nums font-medium text-gray-800">{fmt(String(itemsSubtotal), order.currency)}</dd>
                        </div>
                        {taxSubtotal > 0 && (
                          <div className="flex justify-between gap-6">
                            <dt className="text-gray-500">Tax:</dt>
                            <dd className="tabular-nums text-gray-700">{fmt(String(taxSubtotal), order.currency)}</dd>
                          </div>
                        )}
                        <div className="flex justify-between gap-6">
                          <dt className="text-gray-500">Shipping:</dt>
                          <dd className="tabular-nums text-gray-700">{fmt(String(shippingSubtotal), order.currency)}</dd>
                        </div>
                        <div className="flex justify-between gap-6 border-t border-gray-200 pt-1.5 mt-1">
                          <dt className="font-semibold text-gray-700">Total:</dt>
                          <dd className="tabular-nums font-bold text-gray-900">{fmt(String(orderTotalNum), order.currency)}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                </div>
              </SectionCard>

              {/* SHIPPING LABEL */}
              {order.label && (
                <SectionCard
                  title="Shipment"
                  icon={<Truck size={11} />}
                  action={order.label.isTest ? (
                    <span className="text-[9px] font-bold bg-yellow-100 text-yellow-700 border border-yellow-200 px-1.5 py-px rounded uppercase tracking-wide">Test Label</span>
                  ) : undefined}
                >
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    {order.label.carrier && (
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Carrier</p>
                        <p className="font-semibold text-gray-900">{order.label.carrier}</p>
                      </div>
                    )}
                    {order.label.serviceCode && (
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Service</p>
                        <p className="font-medium text-gray-800">{order.label.serviceCode}</p>
                      </div>
                    )}
                    {order.label.shipmentCost && (
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Label Cost</p>
                        <p className="font-semibold text-gray-900">{fmt(order.label.shipmentCost, order.currency)}</p>
                      </div>
                    )}
                    <div>
                      <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Label Date</p>
                      <p className="font-medium text-gray-700">{fmtDate(order.label.createdAt)}</p>
                    </div>
                    <div className="col-span-2 sm:col-span-4">
                      <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Tracking Number</p>
                      <p className="font-mono font-semibold text-gray-900 text-sm">{order.label.trackingNumber}</p>
                    </div>
                  </div>
                </SectionCard>
              )}

              {/* SHIPMENT INFO — for manually shipped orders (no label) */}
              {!order.label && (order.shipCarrier || order.shipTracking) && (
                <SectionCard title="Shipment" icon={<Truck size={11} />}>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                    {order.shipCarrier && (
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Carrier</p>
                        <p className="font-semibold text-gray-900">{order.shipCarrier}</p>
                      </div>
                    )}
                    {order.shippedAt && (
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Shipped Date</p>
                        <p className="font-medium text-gray-700">{fmtDate(order.shippedAt)}</p>
                      </div>
                    )}
                    {order.shipTracking && (
                      <div className="col-span-2 sm:col-span-4">
                        <p className="text-[10px] text-gray-400 mb-0.5 uppercase tracking-wide">Tracking Number</p>
                        <p className="font-mono font-semibold text-gray-900 text-sm">{order.shipTracking}</p>
                      </div>
                    )}
                  </div>
                </SectionCard>
              )}

              {/* SERIAL NUMBERS (internal inventory serials) */}
              {order.serialAssignments && order.serialAssignments.length > 0 && (
                <SectionCard title={`Serialized Units (${order.serialAssignments.length})`} icon={<Hash size={11} />}>
                  <div className="-mx-4 -mt-3">
                    <table className="min-w-full text-xs">
                      <thead>
                        <tr className="bg-gray-50 border-b border-gray-200">
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide w-8">#</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">Serial Number</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">SKU</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">FMI Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {order.serialAssignments.map((sa, idx) => {
                          const item = order.items.find(i => i.id === sa.orderItemId)
                          return (
                            <tr key={sa.id} className="hover:bg-gray-50">
                              <td className="px-4 py-2 text-gray-400 tabular-nums">{idx + 1}</td>
                              <td className="px-4 py-2 font-mono font-semibold text-gray-900">{sa.inventorySerial.serialNumber}</td>
                              <td className="px-4 py-2 font-mono text-gray-600">{item?.internalSku ?? item?.sellerSku ?? '—'}{item?.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}</td>
                              <td className="px-4 py-2"><SickwCheckButton serial={sa.inventorySerial.serialNumber} compact deviceHint={`${item?.internalSku ?? item?.sellerSku ?? ''} ${item?.title ?? ''}`} /></td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </SectionCard>
              )}

              {/* BACK MARKET SERIALS (IMEI / serial numbers stored on BM items) */}
              {order.orderSource === 'backmarket' && order.items.some(i => (i.bmSerials?.length ?? 0) > 0) && (
                <SectionCard
                  title={`Serial / IMEI Numbers (${order.items.reduce((s, i) => s + (i.bmSerials?.length ?? 0), 0)})`}
                  icon={<Hash size={11} />}
                  action={order.workflowStatus === 'SHIPPED' ? (
                    <BmRetransmitButton orderId={order.id} />
                  ) : undefined}
                >
                  <div className="-mx-4 -mt-3">
                    <table className="min-w-full text-xs">
                      <thead>
                        <tr className="bg-gray-50 border-b border-gray-200">
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide w-8">#</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">Serial / IMEI</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">SKU</th>
                          <th className="px-4 py-2 text-left font-semibold text-gray-500 uppercase tracking-wide">FMI Check</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {(() => {
                          let counter = 0
                          return order.items.flatMap(item =>
                            (item.bmSerials ?? []).map(serial => {
                              counter++
                              return (
                                <tr key={`${item.id}-${serial}`} className="hover:bg-gray-50">
                                  <td className="px-4 py-2 text-gray-400 tabular-nums">{counter}</td>
                                  <td className="px-4 py-2 font-mono font-semibold text-gray-900">{serial}</td>
                                  <td className="px-4 py-2 font-mono text-gray-600">{item.internalSku ?? item.sellerSku ?? '—'}</td>
                                  <td className="px-4 py-2"><SickwCheckButton serial={serial} compact deviceHint={`${item.internalSku ?? item.sellerSku ?? ''} ${item.title ?? ''}`} /></td>
                                </tr>
                              )
                            })
                          )
                        })()}
                      </tbody>
                    </table>
                  </div>
                </SectionCard>
              )}

            </div>
          </div>
        </div>

        {/* ── Footer ──────────────────────────────────────────────────────────── */}
        <div className="px-6 py-3 border-t bg-gray-50 shrink-0 flex items-center justify-between rounded-b-xl">
          <span className="text-[11px] text-gray-400">Last synced from Amazon: {fmtDate(order.lastSyncedAt)}</span>
          <div className="flex items-center gap-3">
            {pendingSkuChanges.size > 0 && (
              <span className="text-[11px] text-amber-600 font-medium">
                {pendingSkuChanges.size} unsaved SKU change{pendingSkuChanges.size !== 1 ? 's' : ''}
              </span>
            )}
            <button
              onClick={handleClose}
              className="h-8 px-5 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-100 transition-colors"
            >
              {pendingSkuChanges.size > 0 ? 'Discard & Close' : 'Close'}
            </button>
            {pendingSkuChanges.size > 0 && (
              <button
                onClick={saveAllPendingChanges}
                disabled={savingSkuChanges}
                className="h-8 px-5 rounded-md bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 transition-colors flex items-center gap-1.5"
              >
                {savingSkuChanges
                  ? <><RefreshCcw size={11} className="animate-spin" /> Saving…</>
                  : 'Save Changes'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Connect ShipStation Modal ─────────────────────────────────────────────────

function ConnectSSModal({ onConnected, onClose }: { onConnected: (acct: SSAccount) => void; onClose: () => void }) {
  const [name, setName] = useState('ShipStation')
  const [key, setKey] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function handleConnect() {
    if (!key.trim()) { setErr('API Key is required'); return }
    setSaving(true); setErr(null)
    try {
      const acct = await apiPost<SSAccount>('/api/shipstation/accounts', { name, apiKey: key.trim(), apiSecret: secret.trim() })
      onConnected(acct)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Connection failed') }
    finally { setSaving(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Truck size={18} className="text-amazon-blue" />
            <h3 className="text-base font-semibold text-gray-900">Connect ShipStation</h3>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
        </div>
        <p className="text-xs text-gray-500 mb-4">Find your API credentials in ShipStation → Account → API Settings.</p>
        {err && <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs mb-3"><AlertCircle size={13} className="mt-0.5 shrink-0" />{err}</div>}
        <div className="space-y-3 mb-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Account Name</label>
            <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue" value={name} onChange={e => setName(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">API Key <span className="text-red-500">*</span></label>
            <input className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amazon-blue" placeholder="e.g. a1b2c3d4e5f6…" value={key} onChange={e => setKey(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">API Secret <span className="text-gray-400 font-normal">(optional — only for V1 keys)</span></label>
            <input type="password" className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amazon-blue" placeholder="Leave blank if using V2 API Key" value={secret} onChange={e => setSecret(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleConnect() }} />
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
          <button onClick={handleConnect} disabled={saving || !key.trim()} className="px-4 py-1.5 text-sm bg-amazon-blue text-white rounded-lg hover:opacity-90 disabled:opacity-50">{saving ? 'Connecting…' : 'Connect'}</button>
        </div>
      </div>
    </div>
  )
}

// ─── Label Panel ───────────────────────────────────────────────────────────────

interface SSShipTo { name: string; street1: string; street2?: string | null; city: string; state: string; postalCode: string; country: string; phone?: string | null }
type SSLookupResult =
  | { status: 'loading' }
  | { status: 'found';     ssOrderId: number; orderStatus: string; shipTo: SSShipTo }
  | { status: 'not_found'; error?: string }

interface SSWarehouseAddress { name: string; street1: string; city: string; state: string; postalCode: string; country: string; phone?: string | null }
interface SSWarehouse { warehouseId: number; warehouseName: string; originAddress: SSWarehouseAddress; isDefault: boolean }

interface SSRate {
  serviceName: string; serviceCode: string; carrierCode: string; carrierName?: string
  shipmentCost: number; otherCost: number; transitDays: number | null; deliveryDate: string | null; rate_id?: string
}

interface LabelPanelProps {
  order: Order; ssAccount: SSAccount | null; onClose: () => void
  onLabelSaved?: () => void  // called after real label is saved to DB
}

const FROM_ZIP_KEY  = 'ss_from_zip'
const WH_KEY        = 'ss_warehouse_id'
// Test mode removed — labels are always real

// Smooth, rounded brand chips (overhaul of the old hard rectangular logo images).
const CARRIER_BRANDS: { test: RegExp; label: ReactNode; cls: string }[] = [
  { test: /fedex/i,         label: <><span className="text-white">Fed</span><span className="text-orange-400">Ex</span></>, cls: 'bg-[#4D148C]' },
  { test: /usps|stamps/i,   label: 'USPS', cls: 'bg-[#004B87] text-white' },
  { test: /\bups\b|ups_/i,  label: 'UPS',  cls: 'bg-[#4B2E12] text-amber-300' },
  { test: /dhl/i,           label: 'DHL',  cls: 'bg-[#FFCC00] text-[#D40511]' },
  { test: /amazon/i,        label: 'Amazon', cls: 'bg-[#232F3E] text-white' },
]

function CarrierLogo({ carrierCode, serviceName, size = 16 }: { carrierCode: string | null | undefined; serviceName?: string | null; size?: number }) {
  const hay = `${carrierCode ?? ''} ${serviceName ?? ''}`.trim()
  if (!hay) return null
  const textSz = size <= 12 ? 'text-[8px]' : size <= 16 ? 'text-[9px]' : 'text-[10px]'
  const brand = CARRIER_BRANDS.find(b => b.test.test(hay))
  if (brand) {
    return <span className={clsx('inline-flex items-center rounded-full px-1.5 py-0.5 font-extrabold tracking-tight leading-none shrink-0 shadow-sm', brand.cls, textSz)}>{brand.label}</span>
  }
  // Unknown carrier → neutral rounded chip with a short label (never a raw image).
  const label = (carrierCode ?? '').trim()
  if (!label) return null
  return <span className={clsx('inline-flex items-center rounded-full px-1.5 py-0.5 font-bold tracking-tight leading-none shrink-0 bg-slate-200 text-slate-600 dark:bg-gray-700 dark:text-gray-200', textSz)}>{label.length > 12 ? `${label.slice(0, 12)}…` : label}</span>
}

function LabelPanel({ order, ssAccount, onClose, onLabelSaved }: LabelPanelProps) {
  const [lookup, setLookup]         = useState<SSLookupResult>({ status: 'loading' })
  const [warehouses, setWarehouses] = useState<SSWarehouse[]>([])
  const [whLoading, setWhLoading]   = useState(false)
  const [selectedWhId, setSelectedWhId] = useState<string>('')
  const [pkg, setPkg]               = useState<PackageDimensions>(DEFAULT_PKG)
  const [weight, setWeight]         = useState<Weight>(DEFAULT_WT)
  const [fromZip, setFromZip]       = useState<string>('')
  const [confirmation, setConfirmation] = useState<string>('none')
  const [fedexPkg, setFedexPkg] = useState<string>('none')
  const [uspsPkg, setUspsPkg] = useState<string>('none')
  const [labelShipDate, setLabelShipDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [upsAccounts, setUpsAccounts] = useState<{ id: string; nickname: string; isDefault: boolean; maskedAccountNumber?: string | null }[]>([])
  const [selectedUpsAccountId, setSelectedUpsAccountId] = useState<string>('')

  // Replacement orders don't exist in ShipStation, so there's no order to look
  // up. Buy an orderless label instead, using the order's own ship-to address
  // (auto-populated below) which the user can edit before purchasing.
  const orderless = !!order.isReplacement
  const [shipToForm, setShipToForm] = useState<SSShipTo>({
    name:       order.shipToName ?? '',
    street1:    order.shipToAddress1 ?? '',
    street2:    order.shipToAddress2 ?? '',
    city:       order.shipToCity ?? '',
    state:      order.shipToState ?? '',
    postalCode: order.shipToPostal ?? '',
    country:    order.shipToCountry ?? 'US',
    phone:      order.shipToPhone ?? '',
  })
  // The address used for rating/buying: the editable form for replacements,
  // otherwise the ShipStation order lookup.
  const effectiveShipTo: SSShipTo | null = orderless
    ? shipToForm
    : (lookup.status === 'found' ? lookup.shipTo : null)

  // Hydrate from localStorage after mount (avoids SSR/client mismatch)
  useEffect(() => {
    try {
      const storedWh   = localStorage.getItem(WH_KEY)
      const storedPkg  = localStorage.getItem(PKG_KEY)
      const storedWt   = localStorage.getItem(WT_KEY)
      const storedZip  = localStorage.getItem(FROM_ZIP_KEY)
      const storedConf = localStorage.getItem(CONF_KEY)
      if (storedWh)   setSelectedWhId(storedWh)
      if (storedPkg)  setPkg(JSON.parse(storedPkg))
      if (storedWt)   setWeight(JSON.parse(storedWt))
      if (storedZip)  setFromZip(storedZip)
      if (storedConf) setConfirmation(JSON.parse(storedConf))
    } catch { /* */ }
  }, [])

  useEffect(() => { localStorage.setItem(PKG_KEY, JSON.stringify(pkg)) }, [pkg])
  useEffect(() => { localStorage.setItem(WT_KEY, JSON.stringify(weight)) }, [weight])
  useEffect(() => { try { localStorage.setItem(FROM_ZIP_KEY, fromZip) } catch { /* */ } }, [fromZip])
  useEffect(() => { localStorage.setItem(CONF_KEY, JSON.stringify(confirmation)) }, [confirmation])
  useEffect(() => { try { localStorage.setItem(WH_KEY, selectedWhId) } catch { /* */ } }, [selectedWhId])

  // Load UPS accounts for BackMarket orders — prefer the credential used when rating
  useEffect(() => {
    if (order.orderSource !== 'backmarket') return
    fetch('/api/ups/credentials')
      .then(r => r.json())
      .then(data => {
        const accts = (data.accounts ?? []) as { id: string; nickname: string; isDefault: boolean; maskedAccountNumber?: string | null }[]
        setUpsAccounts(accts)
        // Use the credential that was used to generate the preset rate, falling back to default
        const presetCred = order.presetRateUpsCredentialId
        const match = presetCred ? accts.find(a => a.id === presetCred) : null
        const def = match ?? accts.find(a => a.isDefault) ?? accts[0]
        if (def) setSelectedUpsAccountId(def.id)
      })
      .catch(() => {})
  }, [order.orderSource, order.presetRateUpsCredentialId])

  const [rates, setRates]               = useState<SSRate[] | null>(null)
  const [amazonServices, setAmazonServices] = useState<{ code: string; name: string; carrierCode: string; carrierName: string; shipmentCost?: number; latestDeliveryDate?: string }[] | null>(null)
  // Amazon Buy Shipping methods Amazon excluded (usually for missing the deliver-by
  // date). Hidden unless the "show all methods" override is on.
  const [amazonServicesRejected, setAmazonServicesRejected] = useState<{ code: string; name: string; carrierCode: string; carrierName: string; rejectionReason: string }[] | null>(null)
  const [showAllAmazon, setShowAllAmazon] = useState(false)
  const [loadingRates, setLoadingRates] = useState(false)
  const [ratesErr, setRatesErr]         = useState<string | null>(null)
  const [fedexDebug, setFedexDebug]     = useState<{ credentialsFound: boolean; requestParams?: unknown; rateCount?: number; oneRatePackaging?: string; oneRateCount?: number; error?: string } | null>(null)
  const [jwtStatus, setJwtStatus]       = useState<'expired' | 'missing' | null>(null)
  const testMode = false

  const [purchasing, setPurchasing]     = useState<string | null>(null)
  const [purchaseErr, setPurchaseErr]   = useState<string | null>(null)
  const [purchased, setPurchased]       = useState<{ trackingNumber: string; labelData: string; labelFormat: string; isTest?: boolean } | null>(null)
  const [savingLabel, setSavingLabel]   = useState(false)

  // ── Transparency code entry state ──
  const [pendingRate, setPendingRate]   = useState<SSRate | null>(null)
  const [tCodes, setTCodes]           = useState<Record<string, string[]>>({}) // orderItemId → codes[]
  const [tSubmitting, setTSubmitting] = useState(false)
  const [tError, setTError]           = useState<string | null>(null)

  const transparencyItems = useMemo(
    () => order.items.filter(i => i.isTransparency),
    [order.items],
  )
  const needsTransparency = transparencyItems.length > 0

  // Check if codes were already submitted (persisted on the order items)
  const codesAlreadySaved = useMemo(
    () => needsTransparency && transparencyItems.every(
      i => (i.transparencyCodes?.length ?? 0) >= i.quantityOrdered,
    ),
    [needsTransparency, transparencyItems],
  )

  // Initialize tCodes from any already-saved codes
  useEffect(() => {
    if (!needsTransparency) return
    const initial: Record<string, string[]> = {}
    for (const item of transparencyItems) {
      const existing = item.transparencyCodes ?? []
      initial[item.orderItemId] = Array.from(
        { length: item.quantityOrdered },
        (_, idx) => existing[idx] ?? '',
      )
    }
    setTCodes(initial)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id])

  useEffect(() => {
    if (orderless) return  // no ShipStation order to look up — uses editable address form
    if (!ssAccount) { setLookup({ status: 'not_found', error: 'No ShipStation account connected.' }); return }
    setLookup({ status: 'loading' })
    fetch(`/api/shipstation/order-lookup?amazonOrderId=${encodeURIComponent(order.amazonOrderId)}`)
      .then(r => r.json())
      .then((data: { found: boolean; ssOrderId?: number; orderStatus?: string; shipTo?: SSShipTo; error?: string }) => {
        if (data.found && data.ssOrderId && data.shipTo) setLookup({ status: 'found', ssOrderId: data.ssOrderId, orderStatus: data.orderStatus ?? '', shipTo: data.shipTo })
        else setLookup({ status: 'not_found', error: data.error })
      })
      .catch(e => setLookup({ status: 'not_found', error: e instanceof Error ? e.message : 'Lookup failed' }))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.amazonOrderId, ssAccount?.id])

  useEffect(() => {
    if (!ssAccount) return
    setWhLoading(true)
    fetch('/api/shipstation/warehouses')
      .then(r => r.ok ? r.json() : Promise.reject())
      .then((data: SSWarehouse[]) => {
        if (!Array.isArray(data) || data.length === 0) return
        setWarehouses(data)
        const stored = data.find(w => String(w.warehouseId) === selectedWhId)
        const wh = stored ?? data.find(w => w.isDefault) ?? data[0]
        setSelectedWhId(String(wh.warehouseId)); setFromZip(wh.originAddress.postalCode)
      })
      .catch(() => {})
      .finally(() => setWhLoading(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ssAccount?.id])

  async function getRates() {
    const shipTo = effectiveShipTo
    if (!shipTo || !fromZip) return
    setLoadingRates(true); setRatesErr(null); setRates(null); setAmazonServices(null); setAmazonServicesRejected(null); setPurchased(null); setJwtStatus(null); setFedexDebug(null)
    try {
      const selectedWh = warehouses.find(w => String(w.warehouseId) === selectedWhId)
      const data = await apiPost<{ rates: SSRate[]; errors?: string[]; jwtExpired?: boolean; amazonServices?: { code: string; name: string; carrierCode: string; carrierName: string; shipmentCost?: number; latestDeliveryDate?: string }[]; amazonServicesRejected?: { code: string; name: string; carrierCode: string; carrierName: string; rejectionReason: string }[]; fedexDebug?: { credentialsFound: boolean; requestParams?: unknown; rateCount?: number; oneRatePackaging?: string; oneRateCount?: number; error?: string } }>(
        '/api/shipstation/rate-shop', {
          warehouseId: selectedWh?.warehouseId, orderId: (!orderless && lookup.status === 'found') ? lookup.ssOrderId : undefined,
          fromPostalCode: fromZip, fromCity: selectedWh?.originAddress.city,
          fromState: selectedWh?.originAddress.state, fromAddress1: selectedWh?.originAddress.street1,
          fromName: selectedWh?.originAddress.name, fromPhone: selectedWh?.originAddress.phone,
          fromCountry: selectedWh?.originAddress.country ?? 'US',
          toState: shipTo.state, toCountry: shipTo.country || 'US',
          toPostalCode: shipTo.postalCode, toCity: shipTo.city,
          toName: shipTo.name, toPhone: shipTo.phone,
          toAddress1: shipTo.street1, toAddress2: shipTo.street2,
          weight: { value: weight.value, units: weight.unit },
          dimensions: { units: pkg.unit, length: pkg.length, width: pkg.width, height: pkg.height },
          confirmation, residential: true,
          ...(fedexPkg !== 'none' ? { fedexPackaging: fedexPkg } : {}),
          ...(uspsPkg !== 'none' ? { packageCode: uspsPkg } : {}),
          ...(selectedUpsAccountId ? { upsCredentialId: selectedUpsAccountId } : {}),
          amazonOrderId: order.amazonOrderId,
          orderSource: order.orderSource ?? 'amazon',
          orderItems: order.items.map(item => ({ orderItemId: item.orderItemId, title: item.title, quantity: item.quantityOrdered })),
          shipDate: labelShipDate,
        })
      setRates(Array.isArray(data.rates) ? data.rates : [])
      if (data.fedexDebug) setFedexDebug(data.fedexDebug)
      if (data.amazonServices?.length) setAmazonServices(data.amazonServices)
      if (data.amazonServicesRejected?.length) setAmazonServicesRejected(data.amazonServicesRejected)
      if (data.jwtExpired) setJwtStatus('expired')
      else if (data.errors?.some(e => e.toLowerCase().includes('session token'))) setJwtStatus('missing')
      if (data.errors?.length) {
        const nonJwt = data.errors.filter(e => !e.toLowerCase().includes('session token'))
        if (nonJwt.length) setRatesErr(nonJwt.join(' · '))
      }
    } catch (e) { setRatesErr(e instanceof Error ? e.message : 'Failed to get rates') }
    finally { setLoadingRates(false) }
  }

  async function submitTransparencyCodes(): Promise<boolean> {
    setTSubmitting(true); setTError(null)
    try {
      const payload = {
        items: transparencyItems.map(item => ({
          orderItemId: item.orderItemId,
          codes: tCodes[item.orderItemId] ?? [],
        })),
      }
      const res = await fetch(`/api/orders/${order.id}/transparency`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: 'Failed to save codes' }))
        setTError(data.error ?? `Error ${res.status}`)
        return false
      }
      return true
    } catch (e) {
      setTError(e instanceof Error ? e.message : 'Failed to save transparency codes')
      return false
    } finally { setTSubmitting(false) }
  }

  async function handleBuyWithTransparency() {
    if (!pendingRate) return
    const ok = await submitTransparencyCodes()
    if (!ok) return
    // Codes saved — proceed with label purchase
    const rate = pendingRate
    setPendingRate(null)
    await executeBuyLabel(rate)
  }

  async function buyLabel(rate: SSRate) {
    // Gate: if order needs transparency codes and they haven't been saved yet
    if (needsTransparency && !codesAlreadySaved) {
      setPendingRate(rate)
      setPurchaseErr(null)
      return // Show transparency code entry UI instead
    }
    await executeBuyLabel(rate)
  }

  async function executeBuyLabel(rate: SSRate) {
    const shipTo = effectiveShipTo
    if (!shipTo) return
    setPurchasing(`${rate.carrierCode}-${rate.serviceCode}`); setPurchaseErr(null)
    try {
      const isFedExDirect = rate.carrierCode === 'fedex_direct'
      const isUpsDirect   = rate.carrierCode === 'ups_direct'
      const selectedWh = warehouses.find(w => String(w.warehouseId) === selectedWhId)

      const isOneRate = isFedExDirect && /\(One Rate\)/.test(rate.serviceName)
      const label = isFedExDirect
        ? await apiPost<{ trackingNumber: string; labelData: string; labelFormat: string; shipmentCost?: number }>(
            '/api/fedex/create-label', {
              serviceCode: rate.serviceCode,
              fromName: selectedWh?.originAddress.name, fromPhone: selectedWh?.originAddress.phone,
              fromAddress1: selectedWh?.originAddress.street1,
              fromCity: selectedWh?.originAddress.city, fromState: selectedWh?.originAddress.state,
              fromPostalCode: fromZip, fromCountry: selectedWh?.originAddress.country ?? 'US',
              toName: shipTo.name, toPhone: shipTo.phone,
              toAddress1: shipTo.street1, toAddress2: shipTo.street2,
              toCity: shipTo.city, toState: shipTo.state,
              toPostalCode: shipTo.postalCode, toCountry: shipTo.country || 'US',
              residential: true,
              weight: { value: weight.value, units: weight.unit },
              dimensions: { units: pkg.unit, length: pkg.length, width: pkg.width, height: pkg.height },
              shipDate: labelShipDate, testLabel: testMode,
              confirmation: confirmation !== 'none' ? confirmation : undefined,
              ...(isOneRate ? { packagingType: fedexPkg, oneRate: true } : {}),
            },
          )
        : isUpsDirect
        ? await apiPost<{ trackingNumber: string; labelData: string; labelFormat: string; shipmentCost?: number }>(
            '/api/ups/create-label', {
              serviceCode: rate.serviceCode,
              fromName: selectedWh?.originAddress.name, fromPhone: selectedWh?.originAddress.phone,
              fromAddress1: selectedWh?.originAddress.street1, fromAddress2: selectedWh?.originAddress.street2,
              fromCity: selectedWh?.originAddress.city, fromState: selectedWh?.originAddress.state,
              fromPostalCode: fromZip, fromCountry: selectedWh?.originAddress.country ?? 'US',
              toName: shipTo.name, toPhone: shipTo.phone,
              toAddress1: shipTo.street1, toAddress2: shipTo.street2,
              toCity: shipTo.city, toState: shipTo.state,
              toPostalCode: shipTo.postalCode, toCountry: shipTo.country || 'US',
              weight: { value: weight.value, units: weight.unit },
              dimensions: { units: pkg.unit, length: pkg.length, width: pkg.width, height: pkg.height },
              shipDate: labelShipDate,
              confirmation: confirmation !== 'none' ? confirmation : undefined,
              ...(selectedUpsAccountId ? { upsCredentialId: selectedUpsAccountId } : {}),
            },
          )
        : await apiPost<{ trackingNumber: string; labelData: string; labelFormat: string; shipmentCost?: number }>(
            '/api/shipstation/label-for-order', {
              ...((!orderless && lookup.status === 'found') ? { orderId: lookup.ssOrderId } : {}),
              carrierCode: rate.carrierCode, serviceCode: rate.serviceCode,
              packageCode: uspsPkg !== 'none' ? uspsPkg : 'package', confirmation, shipDate: labelShipDate,
              weight: { value: weight.value, units: weight.unit },
              dimensions: { units: pkg.unit, length: pkg.length, width: pkg.width, height: pkg.height },
              testLabel: testMode,
              ...(rate.rate_id ? { rateId: rate.rate_id } : {}),
              // Orderless (replacement) label: send both addresses so ShipStation
              // can build the label with no linked order (V1 /shipments/createlabel).
              ...(orderless ? {
                orderNumber: order.amazonOrderId,
                shipFrom: {
                  name:       selectedWh?.originAddress.name ?? '',
                  street1:    selectedWh?.originAddress.street1 ?? '',
                  city:       selectedWh?.originAddress.city ?? '',
                  state:      selectedWh?.originAddress.state ?? '',
                  postalCode: fromZip,
                  country:    selectedWh?.originAddress.country ?? 'US',
                  phone:      selectedWh?.originAddress.phone ?? null,
                },
                shipTo: {
                  name:       shipTo.name,
                  street1:    shipTo.street1,
                  street2:    shipTo.street2 || null,
                  city:       shipTo.city,
                  state:      shipTo.state,
                  postalCode: shipTo.postalCode,
                  country:    shipTo.country || 'US',
                  phone:      shipTo.phone || null,
                  residential: true,
                },
              } : {}),
            },
          )
      setPurchased({ ...label, isTest: testMode })

      // ── Save real label to DB and move order to Awaiting Verification ──────
      if (!testMode) {
        setSavingLabel(true)
        try {
          await apiPost(`/api/orders/${order.id}/save-label`, {
            trackingNumber: label.trackingNumber,
            labelData:      label.labelData,
            labelFormat:    label.labelFormat ?? 'pdf',
            shipmentCost:   rate.shipmentCost + rate.otherCost,
            carrier:        rate.carrierCode,
            serviceCode:    rate.serviceCode,
            isAmazonBuyShipping: !!rate.rate_id,
            ...((label as Record<string, unknown>).shipmentId ? { ssShipmentId: (label as Record<string, unknown>).shipmentId } : {}),
          })

          // Notify parent so the unshipped list refreshes and order disappears
          onLabelSaved?.()
        } catch (e) {
          // Non-fatal: label was purchased, just couldn't save to DB
          console.error('[LabelPanel] Failed to save label to DB:', e)
        } finally { setSavingLabel(false) }
      }
    } catch (e) { setPurchaseErr(e instanceof Error ? e.message : 'Failed to create label') }
    finally { setPurchasing(null) }
  }

  const ratesReady = !!effectiveShipTo && !!fromZip

  // NOTE: deliver-by filtering removed — Amazon Buy Shipping now only returns
  // methods that meet the order's deliver-by date, so all returned rates are
  // shown as-is (no hiding / "misses date" flags).

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex flex-col w-[480px] bg-white shadow-2xl border-l border-gray-200">
      <div className="flex items-center justify-between px-5 py-4 border-b bg-gray-50 shrink-0">
        <div>
          <h2 className="font-semibold text-gray-900 text-sm flex items-center gap-2"><Truck size={15} className="text-[#FF9900]" /> Shipping Rates</h2>
          <p className="text-xs text-gray-500 mt-0.5 font-mono">{order.amazonOrderId}</p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={onClose} className="p-1.5 hover:bg-gray-200 rounded"><X size={16} /></button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {purchased && (
          <div className={clsx('border rounded-xl p-4 space-y-3', purchased.isTest ? 'bg-amber-50 border-amber-300' : 'bg-green-50 border-green-200')}>
            <div className={clsx('flex items-center gap-2', purchased.isTest ? 'text-amber-700' : 'text-green-700')}>
              {purchased.isTest ? <FlaskConical size={18} /> : <CheckCircle2 size={18} />}
              <span className="font-semibold text-sm">{purchased.isTest ? 'Test Label Created' : 'Label Created!'}</span>
              {purchased.isTest && <span className="ml-auto text-xs font-bold bg-amber-200 text-amber-800 px-2 py-0.5 rounded-full">TEST — not shipped</span>}
              {!purchased.isTest && savingLabel && <span className="ml-auto text-xs text-green-600 flex items-center gap-1"><RefreshCcw size={10} className="animate-spin" /> Saving…</span>}
              {!purchased.isTest && !savingLabel && <span className="ml-auto text-xs font-semibold text-green-700 bg-green-200 px-2 py-0.5 rounded-full">Moved to Awaiting Verification</span>}
            </div>
            <div>
              <p className="text-xs font-medium text-gray-600 mb-0.5">Tracking Number</p>
              <p className="font-mono text-sm font-bold text-gray-900">{purchased.trackingNumber}</p>
            </div>
            <button onClick={async () => {
                downloadLabelData(purchased.labelData, purchased.labelFormat, `label-${order.amazonOrderId}`)
              }}
              className="w-full flex items-center justify-center gap-2 bg-green-600 text-white text-sm font-medium py-2 rounded-lg hover:bg-green-700">
              <Download size={14} /> Download Label
            </button>
            <button onClick={() => { setPurchased(null); setRates(null) }} className="w-full text-xs text-gray-500 hover:text-gray-700 text-center">Buy another label</button>
          </div>
        )}

        {!purchased && (<>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-1.5">
            {order.items.map(item => (
              <div key={item.id} className="flex items-start gap-2 text-xs">
                <span className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-white pl-2 pr-1.5 py-0.5 shrink-0">
                  <span className="text-[13px] font-semibold text-gray-900 leading-tight">{item.internalSku ?? item.sellerSku ?? '—'}</span>
                  {item.mappedGradeName && <GradeBadge grade={item.mappedGradeName} size="xs" />}
                </span>
                <span className="text-gray-500">×{item.quantityOrdered}</span>
                <span className="text-gray-700 truncate">{item.title ?? '—'}</span>
              </div>
            ))}
          </div>

          {orderless ? (
          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Ship To</h3>
              <span className="text-[10px] bg-blue-100 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded font-medium uppercase tracking-wide">Replacement — editable</span>
            </div>
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-3 grid grid-cols-2 gap-2">
              {([
                ['name',       'Name',      'col-span-2'],
                ['street1',    'Address 1', 'col-span-2'],
                ['street2',    'Address 2', 'col-span-2'],
                ['city',       'City',      ''],
                ['state',      'State',     ''],
                ['postalCode', 'ZIP',       ''],
                ['country',    'Country',   ''],
                ['phone',      'Phone',     'col-span-2'],
              ] as [keyof SSShipTo, string, string][]).map(([field, label, span]) => (
                <label key={field} className={clsx('flex flex-col gap-0.5', span)}>
                  <span className="text-[10px] font-medium text-gray-500 uppercase tracking-wide">{label}</span>
                  <input
                    value={(shipToForm[field] as string) ?? ''}
                    onChange={e => setShipToForm(prev => ({ ...prev, [field]: e.target.value }))}
                    className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]"
                  />
                </label>
              ))}
            </div>
          </section>
          ) : (
          <section>
            <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">ShipStation Order</h3>
            {lookup.status === 'loading' && <div className="flex items-center gap-2 text-sm text-gray-500 py-2"><RefreshCcw size={13} className="animate-spin" /> Looking up order…</div>}
            {lookup.status === 'not_found' && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 space-y-1">
                <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5"><AlertCircle size={13} /> Order not found in ShipStation</p>
                <p className="text-xs text-amber-700">{lookup.error ?? 'Make sure your Amazon store is connected to ShipStation and orders are synced.'}</p>
              </div>
            )}
            {lookup.status === 'found' && (
              <div className="rounded-lg border border-green-300 bg-green-50 px-3 py-2.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-green-700"><CheckCircle2 size={13} /> Found — SS #{lookup.ssOrderId}</span>
                  <span className="text-[10px] bg-green-200 text-green-800 px-1.5 py-0.5 rounded font-medium uppercase tracking-wide">{lookup.orderStatus.replace(/_/g, ' ')}</span>
                </div>
                <div className="text-xs text-green-800 space-y-0.5 pt-0.5">
                  {lookup.shipTo.name    && <p className="font-medium">{lookup.shipTo.name}</p>}
                  {lookup.shipTo.street1 && <p>{lookup.shipTo.street1}{lookup.shipTo.street2 ? `, ${lookup.shipTo.street2}` : ''}</p>}
                  <p>{[lookup.shipTo.city, lookup.shipTo.state, lookup.shipTo.postalCode].filter(Boolean).join(' ')}</p>
                </div>
              </div>
            )}
          </section>
          )}

          <section>
            <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">Package</h3>
            {fedexPkg !== 'none' ? (
              <p className="text-xs text-purple-600 mb-2">Dimensions provided by FedEx packaging ({fedexPkg.replace(/FEDEX_/,'').replace(/_/g,' ')})</p>
            ) : uspsPkg !== 'none' ? (
              <p className="text-xs text-blue-600 mb-2">USPS packaging: {uspsPkg.replace(/_/g, ' ')}</p>
            ) : (
            <div className="flex gap-2 mb-2">
              {(['length', 'width', 'height'] as const).map(dim => (
                <div key={dim} className="flex-1 flex flex-col gap-1">
                  <label className="text-xs font-medium text-gray-600 capitalize">{dim}</label>
                  <input type="number" min={0} step={0.1} value={pkg[dim]} onChange={e => setPkg(p => ({ ...p, [dim]: parseFloat(e.target.value) || 0 }))} className="h-8 rounded border border-gray-300 px-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF9900]" />
                </div>
              ))}
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-gray-600">Unit</label>
                <select value={pkg.unit} onChange={e => setPkg(p => ({ ...p, unit: e.target.value as PackageDimensions['unit'] }))} className="h-8 rounded border border-gray-300 px-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                  <option value="inches">in</option><option value="centimeters">cm</option>
                </select>
              </div>
            </div>
            )}
            <div className="flex gap-2">
              <div className="flex-1 flex flex-col gap-1">
                <label className="text-xs font-medium text-gray-600">Weight</label>
                <input type="number" min={0} step={0.1} value={weight.value} onChange={e => setWeight(w => ({ ...w, value: parseFloat(e.target.value) || 0 }))} className="h-8 rounded border border-gray-300 px-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#FF9900]" />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-gray-600">Unit</label>
                <select value={weight.unit} onChange={e => setWeight(w => ({ ...w, unit: e.target.value as Weight['unit'] }))} className="h-8 rounded border border-gray-300 px-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                  <option value="ounces">oz</option><option value="pounds">lb</option><option value="grams">g</option><option value="kilograms">kg</option>
                </select>
              </div>
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-2">Shipping Options</h3>
            <div className="flex gap-3 flex-wrap">
              <div className="flex flex-col gap-1 flex-1 min-w-0">
                <label className="text-xs font-medium text-gray-600">Ship From</label>
                {whLoading ? <div className="flex items-center gap-1.5 h-8 text-xs text-gray-400"><RefreshCcw size={11} className="animate-spin" /> Loading…</div>
                : warehouses.length > 0 ? (
                  <select value={selectedWhId} onChange={e => { const wh = warehouses.find(w => String(w.warehouseId) === e.target.value); if (wh) { setSelectedWhId(String(wh.warehouseId)); setFromZip(wh.originAddress.postalCode); setRates(null) } }} className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900] truncate">
                    {warehouses.map(wh => <option key={wh.warehouseId} value={String(wh.warehouseId)}>{wh.warehouseName} — {wh.originAddress.city}, {wh.originAddress.state} {wh.originAddress.postalCode}</option>)}
                  </select>
                ) : (
                  <input value={fromZip} onChange={e => { setFromZip(e.target.value); setRates(null) }} placeholder="e.g. 78701" maxLength={10} className="h-8 w-28 rounded border border-gray-300 px-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#FF9900]" />
                )}
              </div>
              <div className="flex flex-col gap-1 shrink-0">
                <label className="text-xs font-medium text-gray-600">Confirmation</label>
                <select value={confirmation} onChange={e => { setConfirmation(e.target.value); setRates(null) }} className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                  <option value="none">None</option><option value="delivery">Delivery</option><option value="signature">Signature</option><option value="adult_signature">Adult Signature</option>
                </select>
              </div>
              <div className="flex flex-col gap-1 shrink-0">
                <label className="text-xs font-medium text-gray-600">USPS Packaging</label>
                <select value={uspsPkg} onChange={e => { setUspsPkg(e.target.value); setRates(null) }} className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                  <option value="none">None (package)</option>
                  <option value="flat_rate_envelope">Flat Rate Envelope</option>
                  <option value="padded_flat_rate_envelope">Padded Flat Rate Envelope</option>
                  <option value="legal_flat_rate_envelope">Legal Flat Rate Envelope</option>
                  <option value="small_flat_rate_box">Small Flat Rate Box</option>
                  <option value="medium_flat_rate_box">Medium Flat Rate Box</option>
                  <option value="large_flat_rate_box">Large Flat Rate Box</option>
                  <option value="regional_rate_box_a">Regional Rate Box A</option>
                  <option value="regional_rate_box_b">Regional Rate Box B</option>
                  <option value="large_envelope_or_flat">Large Envelope / Flat</option>
                  <option value="thick_envelope">Thick Envelope</option>
                </select>
              </div>
              {order.orderSource === 'backmarket' && (
                <div className="flex flex-col gap-1 shrink-0">
                  <label className="text-xs font-medium text-gray-600">FedEx Packaging</label>
                  <select value={fedexPkg} onChange={e => { setFedexPkg(e.target.value); setRates(null) }} className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                    <option value="none">None</option>
                    <option value="FEDEX_ENVELOPE">FedEx Envelope</option>
                    <option value="FEDEX_PAK">FedEx Pak</option>
                    <option value="FEDEX_SMALL_BOX">FedEx Small Box</option>
                    <option value="FEDEX_MEDIUM_BOX">FedEx Medium Box</option>
                    <option value="FEDEX_LARGE_BOX">FedEx Large Box</option>
                    <option value="FEDEX_EXTRA_LARGE_BOX">FedEx Extra Large Box</option>
                    <option value="FEDEX_TUBE">FedEx Tube</option>
                  </select>
                </div>
              )}
              {order.orderSource === 'backmarket' && upsAccounts.length > 1 && (
                <div className="flex flex-col gap-1 shrink-0">
                  <label className="text-xs font-medium text-gray-600">UPS Account</label>
                  <select value={selectedUpsAccountId} onChange={e => { setSelectedUpsAccountId(e.target.value); setRates(null) }} className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]">
                    {upsAccounts.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.nickname}{a.maskedAccountNumber ? ` (${a.maskedAccountNumber})` : ''}{a.isDefault ? ' ★' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex flex-col gap-1 shrink-0">
                <label className="text-xs font-medium text-gray-600">Ship Date</label>
                <input type="date" value={labelShipDate} onChange={e => { setLabelShipDate(e.target.value); setRates(null) }}
                  min={new Date().toISOString().slice(0, 10)}
                  className="h-8 rounded border border-gray-300 px-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-[#FF9900]" />
              </div>
            </div>
          </section>

          {jwtStatus && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-800 text-xs">
              <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-500" />
              <div className="flex-1 min-w-0">
                <p className="font-semibold">{jwtStatus === 'expired' ? 'Amazon Buy Shipping session token expired' : 'Amazon Buy Shipping not configured'}</p>
                <p className="mt-0.5 text-amber-700">{jwtStatus === 'expired' ? 'Refresh your ShipStation session token to get Amazon rates.' : 'Add a ShipStation session token to get Amazon Buy Shipping rates.'}</p>
              </div>
              <a href="/shipstation" target="_blank" rel="noreferrer" className="shrink-0 text-xs font-semibold text-amber-800 underline underline-offset-2 hover:text-amber-900 whitespace-nowrap">Settings →</a>
            </div>
          )}

          <button onClick={getRates} disabled={loadingRates || !ratesReady}
            className={clsx('w-full h-10 rounded-md text-sm font-semibold flex items-center justify-center gap-2 transition-colors',
              loadingRates || !ratesReady ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-[#FF9900] text-white hover:bg-orange-500')}>
            {loadingRates ? <><RefreshCcw size={13} className="animate-spin" /> Getting rates…</> : 'Get Shipping Rates'}
          </button>

          {ratesErr && <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={13} className="shrink-0 mt-0.5" /><span>{ratesErr}</span></div>}
          {purchaseErr && <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={13} className="shrink-0 mt-0.5" /><span>{purchaseErr}</span></div>}

          {fedexDebug && (
            <details className="rounded-lg border border-gray-200 bg-gray-50 text-xs">
              <summary className="cursor-pointer px-3 py-2 font-medium text-gray-600 select-none">FedEx Debug Info</summary>
              <pre className="px-3 pb-3 pt-1 text-[11px] text-gray-500 overflow-x-auto whitespace-pre-wrap break-all">{JSON.stringify(fedexDebug, null, 2)}</pre>
            </details>
          )}

          {/* ── Transparency Code Entry (shown when user clicks Buy on an order that needs codes) ── */}
          {pendingRate && needsTransparency && (
            <section className="rounded-xl border-2 border-teal-300 bg-teal-50/50 p-4 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldCheck size={16} className="text-teal-600" />
                <h3 className="text-sm font-semibold text-teal-800">Transparency Codes Required</h3>
              </div>
              <p className="text-xs text-teal-700">
                Enter the Transparency code for each unit before purchasing the label.
              </p>

              {transparencyItems.map(item => (
                <div key={item.orderItemId} className="space-y-2">
                  <div className="flex items-center gap-2 text-xs">
                    <div>
                      <span className="font-mono font-semibold text-gray-700">{item.internalSku ?? item.sellerSku ?? item.asin ?? '—'}</span>
                      {item.mappedGradeName && <span className="block mt-0.5"><GradeBadge grade={item.mappedGradeName} size="xs" /></span>}
                    </div>
                    <span className="text-gray-400">×{item.quantityOrdered}</span>
                    <span className="text-gray-500 truncate">{item.title ?? ''}</span>
                  </div>
                  {Array.from({ length: item.quantityOrdered }, (_, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <label className="text-xs text-gray-500 w-16 shrink-0">Code {idx + 1}</label>
                      <input
                        type="text"
                        value={tCodes[item.orderItemId]?.[idx] ?? ''}
                        onChange={e => {
                          const val = e.target.value
                          setTCodes(prev => {
                            const codes = [...(prev[item.orderItemId] ?? Array(item.quantityOrdered).fill(''))]
                            codes[idx] = val
                            return { ...prev, [item.orderItemId]: codes }
                          })
                        }}
                        placeholder="Scan or enter transparency code"
                        className="flex-1 h-8 rounded border border-gray-300 px-2 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-teal-400 focus:border-teal-400"
                        autoFocus={idx === 0}
                      />
                    </div>
                  ))}
                </div>
              ))}

              {tError && (
                <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                  <AlertCircle size={13} className="shrink-0 mt-0.5" /><span>{tError}</span>
                </div>
              )}

              <div className="flex gap-2">
                <button
                  onClick={handleBuyWithTransparency}
                  disabled={tSubmitting || transparencyItems.some(i => (tCodes[i.orderItemId] ?? []).some(c => !c.trim()))}
                  className={clsx(
                    'flex-1 h-10 rounded-md text-sm font-semibold flex items-center justify-center gap-2 transition-colors',
                    tSubmitting || transparencyItems.some(i => (tCodes[i.orderItemId] ?? []).some(c => !c.trim()))
                      ? 'bg-gray-200 text-gray-400 cursor-not-allowed'
                      : 'bg-teal-600 text-white hover:bg-teal-700',
                  )}
                >
                  {tSubmitting
                    ? <><RefreshCcw size={13} className="animate-spin" /> Saving codes…</>
                    : <><ShieldCheck size={13} /> Submit Codes & Buy Label</>}
                </button>
                <button
                  onClick={() => { setPendingRate(null); setTError(null) }}
                  disabled={tSubmitting}
                  className="px-4 h-10 rounded-md text-sm font-medium text-gray-600 border border-gray-300 hover:bg-gray-100 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </section>
          )}

          {((amazonServices?.length ?? 0) > 0 || (amazonServicesRejected?.length ?? 0) > 0) && (() => {
            const shown = [...(amazonServices ?? [])].sort((a, b) => (a.shipmentCost ?? 999) - (b.shipmentCost ?? 999))
            const rejected = amazonServicesRejected ?? []
            return (
            <section className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Amazon Buy Shipping — {shown.length} service{shown.length !== 1 ? 's' : ''}</h3>
                  <p className="text-[10px] text-gray-400 mt-0.5">Amazon discounted &amp; seller-protected rates.</p>
                </div>
                {rejected.length > 0 && (
                  <label className="flex items-center gap-1.5 text-[10px] font-medium text-gray-500 cursor-pointer shrink-0 whitespace-nowrap" title="Also show methods Amazon excluded for missing the deliver-by date">
                    <input type="checkbox" checked={showAllAmazon} onChange={e => setShowAllAmazon(e.target.checked)} className="rounded border-gray-300 text-[#FF9900] focus:ring-[#FF9900]" />
                    Show all ({rejected.length} past deliver-by)
                  </label>
                )}
              </div>
              {shown.length === 0 && !showAllAmazon && (
                <p className="text-[11px] text-gray-400 italic">No methods meet the deliver-by date — tick “Show all” to see {rejected.length} later option{rejected.length !== 1 ? 's' : ''}.</p>
              )}
              {shown.map((svc, idx) => {
                const key = `${svc.carrierCode}-${svc.code}`, isBuying = purchasing === key
                return (
                  <div key={`${key}-${idx}`} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[#FF9900]/40 bg-orange-50/40 hover:border-[#FF9900] transition-colors">
                    <div className="min-w-0 flex items-center gap-2.5">
                      <CarrierLogo carrierCode={svc.carrierName} size={14} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">{svc.name}</p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {svc.carrierName}{svc.latestDeliveryDate ? ` · Est. ${new Date(svc.latestDeliveryDate).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {svc.shipmentCost !== undefined ? <span className="text-sm font-bold text-gray-900">${svc.shipmentCost.toFixed(2)}</span> : <span className="text-xs text-gray-400 italic">Price at purchase</span>}
                      <button onClick={() => buyLabel({ serviceName: svc.name, serviceCode: svc.code, carrierCode: svc.carrierCode, carrierName: svc.carrierName, shipmentCost: svc.shipmentCost ?? 0, otherCost: 0, transitDays: null, deliveryDate: null })} disabled={!!purchasing}
                        className={clsx('flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-semibold transition-colors', purchasing ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-[#FF9900] text-white hover:bg-orange-500')}>
                        {isBuying ? <RefreshCcw size={11} className="animate-spin" /> : <Download size={11} />}{isBuying ? 'Buying…' : 'Buy'}
                      </button>
                    </div>
                  </div>
                )
              })}

              {/* Override: methods Amazon excluded for missing the deliver-by date. */}
              {showAllAmazon && rejected.map((svc, idx) => {
                const key = `${svc.carrierCode}-${svc.code}`, isBuying = purchasing === key
                return (
                  <div key={`rej-${key}-${idx}`} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-amber-300 bg-amber-50/50">
                    <div className="min-w-0 flex items-center gap-2.5">
                      <CarrierLogo carrierCode={svc.carrierName} size={14} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">{svc.name}</p>
                        <p className="text-[11px] text-amber-700 mt-0.5 truncate" title={svc.rejectionReason}>Past deliver-by · {svc.rejectionReason}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-gray-400 italic">Price at purchase</span>
                      <button onClick={() => buyLabel({ serviceName: svc.name, serviceCode: svc.code, carrierCode: svc.carrierCode, carrierName: svc.carrierName, shipmentCost: 0, otherCost: 0, transitDays: null, deliveryDate: null })} disabled={!!purchasing}
                        className={clsx('flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-semibold transition-colors', purchasing ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-amber-500 text-white hover:bg-amber-600')}>
                        {isBuying ? <RefreshCcw size={11} className="animate-spin" /> : <Download size={11} />}{isBuying ? 'Buying…' : 'Buy'}
                      </button>
                    </div>
                  </div>
                )
              })}
            </section>
            )
          })()}

          {rates !== null && rates.length > 0 && (() => {
            const visibleRates = rates
            const ssRates = visibleRates.filter(r => r.carrierCode !== 'fedex_direct' && r.carrierCode !== 'ups_direct')
            const fedexDirectRates = visibleRates.filter(r => r.carrierCode === 'fedex_direct')
            const upsDirectRates = visibleRates.filter(r => r.carrierCode === 'ups_direct')
            const renderRate = (rate: SSRate, idx: number) => {
              const total = rate.shipmentCost + rate.otherCost, isBuying = purchasing === `${rate.carrierCode}-${rate.serviceCode}`
              // Compute estimated delivery date: use deliveryDate if provided, otherwise transit days + ship date
              let estDelivery: string | null = null
              if (rate.deliveryDate) {
                estDelivery = new Date(rate.deliveryDate).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
              } else if (rate.transitDays != null && rate.transitDays > 0) {
                const d = new Date(labelShipDate)
                // Add transit days, skipping weekends for ground services
                let remaining = rate.transitDays
                while (remaining > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) remaining-- }
                estDelivery = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
              }
              return (
                <div key={`${rate.carrierCode}-${rate.serviceCode}-${idx}`} className="flex items-center justify-between gap-3 p-3 rounded-lg border border-gray-200 hover:border-[#FF9900] transition-colors">
                  <div className="min-w-0 flex items-center gap-2.5">
                    <CarrierLogo carrierCode={rate.carrierCode} size={14} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">{rate.serviceName}</p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {rate.carrierName ?? rate.carrierCode}{estDelivery ? ` · Est. ${estDelivery}` : rate.transitDays != null ? ` · ${rate.transitDays}d` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-bold text-gray-900">${total.toFixed(2)}</span>
                    <button onClick={() => buyLabel(rate)} disabled={!!purchasing}
                      className={clsx('flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-semibold transition-colors', purchasing ? 'bg-gray-200 text-gray-400 cursor-not-allowed' : 'bg-[#FF9900] text-white hover:bg-orange-500')}>
                      {isBuying ? <RefreshCcw size={11} className="animate-spin" /> : <Download size={11} />}{isBuying ? 'Buying…' : 'Buy'}
                    </button>
                  </div>
                </div>
              )
            }
            return (
              <div className="space-y-4">
                {ssRates.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">ShipStation Rates ({ssRates.length})</h3>
                    {ssRates.map(renderRate)}
                  </section>
                )}
                {fedexDirectRates.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-xs font-semibold text-purple-700 uppercase tracking-wide flex items-center gap-1.5"><CarrierLogo carrierCode="fedex_direct" size={12} /> FedEx Direct Rates ({fedexDirectRates.length})</h3>
                    {fedexDirectRates.map(renderRate)}
                  </section>
                )}
                {upsDirectRates.length > 0 && (
                  <section className="space-y-2">
                    <h3 className="text-xs font-semibold text-amber-700 uppercase tracking-wide flex items-center gap-1.5"><CarrierLogo carrierCode="ups_direct" size={12} /> UPS Direct Rates ({upsDirectRates.length})</h3>
                    {upsDirectRates.map(renderRate)}
                  </section>
                )}
              </div>
            )
          })()}
          {rates !== null && rates.length === 0 && <p className="text-sm text-gray-500 text-center py-2">No shipping rates available for this route.</p>}
        </>)}
      </div>
    </div>
  )
}

// ─── Tab configuration ────────────────────────────────────────────────────────

interface ShippingPreset {
  id: string; name: string; carrierCode: string; serviceCode: string | null; packageCode: string | null
  weightValue: number; weightUnit: string; dimLength: number | null; dimWidth: number | null; dimHeight: number | null
  dimUnit: string; confirmation: string | null; insuredValue: number | null; insuranceProvider: string | null
  upsCredentialId: string | null; isDefault: boolean
}

interface PackagePreset {
  id: string; name: string; packageCode: string | null
  weightValue: number; weightUnit: string; dimLength: number | null; dimWidth: number | null; dimHeight: number | null
  dimUnit: string; confirmation: string | null; isDefault: boolean
}

// ─── Preset Management Modal ───────────────────────────────────────────────────

const WEIGHT_UNITS = ['ounces', 'pounds', 'grams', 'kilograms'] as const
const DIM_UNITS    = ['inches', 'centimeters'] as const
const CONF_OPTIONS = ['none', 'delivery', 'signature', 'adult_signature'] as const

interface SSCarrierOption  { code: string; name: string; nickname: string | null }
interface SSServiceOption  { code: string; name: string }
interface SSPackageOption  { code: string; name: string }

function PresetManagementModal({ onClose, onChange }: {
  onClose: () => void
  onChange: () => void
}) {
  const [presets, setPresets]   = useState<ShippingPreset[]>([])
  const [loading, setLoading]   = useState(true)
  const [editing, setEditing]   = useState<ShippingPreset | null>(null)
  const [creating, setCreating] = useState(false)
  const [saving, setSaving]     = useState(false)
  const [err, setErr]           = useState<string | null>(null)

  // Carrier / service / package options
  const [carriers, setCarriers]     = useState<SSCarrierOption[]>([])
  const [services, setServices]     = useState<SSServiceOption[]>([])
  const [packages, setPackages]     = useState<SSPackageOption[]>([])
  const [loadingCarriers, setLoadingCarriers] = useState(false)
  const [loadingServices, setLoadingServices] = useState(false)
  const [loadingPackages, setLoadingPackages] = useState(false)
  const [upsAccounts, setUpsAccounts] = useState<{ id: string; nickname: string; isDefault: boolean }[]>([])
  const [loadingUpsAccounts, setLoadingUpsAccounts] = useState(false)

  const blankPreset: Omit<ShippingPreset, 'id'> = {
    name: '', carrierCode: '', serviceCode: null, packageCode: null,
    weightValue: 16, weightUnit: 'ounces', dimLength: null, dimWidth: null, dimHeight: null,
    dimUnit: 'inches', confirmation: null, insuredValue: null, insuranceProvider: null, upsCredentialId: null, isDefault: false,
  }
  const [form, setForm] = useState<Omit<ShippingPreset, 'id'>>(blankPreset)

  function loadPresets() {
    setLoading(true)
    fetch('/api/shipping-presets')
      .then(r => r.json()).then(d => setPresets(Array.isArray(d) ? d : []))
      .catch(() => {}).finally(() => setLoading(false))
  }

  useEffect(() => {
    loadPresets()
    // Load V1 carriers for the dropdown
    setLoadingCarriers(true)
    fetch('/api/shipstation/carriers')
      .then(r => r.ok ? r.json() : null)
      .then((d: { v1?: { ok: boolean; carriers?: { code: string; name: string; nickname: string | null }[] } } | null) => {
        if (d?.v1?.ok && Array.isArray(d.v1.carriers)) {
          setCarriers([...d.v1.carriers.map(c => ({ code: c.code, name: c.name, nickname: c.nickname })), { code: 'fedex_direct', name: 'FedEx Direct', nickname: null }, { code: 'ups_direct', name: 'UPS Direct', nickname: null }])
        }
      })
      .catch(() => {})
      .finally(() => setLoadingCarriers(false))
    // Load UPS API accounts for ups_direct presets
    setLoadingUpsAccounts(true)
    fetch('/api/ups/credentials')
      .then(r => r.ok ? r.json() : null)
      .then((d: { configured?: boolean; accounts?: { id: string; nickname: string; isDefault: boolean }[] } | null) => {
        if (d?.accounts) setUpsAccounts(d.accounts)
      })
      .catch(() => {})
      .finally(() => setLoadingUpsAccounts(false))
  }, [])

  const FEDEX_DIRECT_SERVICES = [
    { code: 'FEDEX_GROUND',         name: 'FedEx Ground' },
    { code: 'GROUND_HOME_DELIVERY', name: 'FedEx Home Delivery' },
    { code: 'FEDEX_EXPRESS_SAVER',  name: 'FedEx Express Saver' },
    { code: 'FEDEX_2_DAY',          name: 'FedEx 2Day' },
    { code: 'FEDEX_2_DAY_AM',       name: 'FedEx 2Day AM' },
    { code: 'STANDARD_OVERNIGHT',   name: 'FedEx Standard Overnight' },
    { code: 'PRIORITY_OVERNIGHT',   name: 'FedEx Priority Overnight' },
    { code: 'FIRST_OVERNIGHT',      name: 'FedEx First Overnight' },
    { code: 'SMART_POST',           name: 'FedEx SmartPost' },
  ]
  const FEDEX_DIRECT_PACKAGES = [
    { code: 'YOUR_PACKAGING',        name: 'Your Packaging' },
    { code: 'FEDEX_ENVELOPE',        name: 'FedEx Envelope' },
    { code: 'FEDEX_PAK',             name: 'FedEx Pak' },
    { code: 'FEDEX_SMALL_BOX',       name: 'FedEx Small Box' },
    { code: 'FEDEX_MEDIUM_BOX',      name: 'FedEx Medium Box' },
    { code: 'FEDEX_LARGE_BOX',       name: 'FedEx Large Box' },
    { code: 'FEDEX_EXTRA_LARGE_BOX', name: 'FedEx Extra Large Box' },
    { code: 'FEDEX_TUBE',            name: 'FedEx Tube' },
  ]
  const UPS_DIRECT_SERVICES = [
    { code: '03', name: 'UPS Ground' },
    { code: '12', name: 'UPS 3-Day Select' },
    { code: '02', name: 'UPS 2nd Day Air' },
    { code: '59', name: 'UPS 2nd Day Air A.M.' },
    { code: '13', name: 'UPS Next Day Air Saver' },
    { code: '01', name: 'UPS Next Day Air' },
    { code: '14', name: 'UPS Next Day Air Early' },
  ]

  // Load services + packages whenever the selected carrier changes
  useEffect(() => {
    if (!form.carrierCode) { setServices([]); setPackages([]); return }
    setServices([]); setPackages([])
    if (form.carrierCode === 'fedex_direct') {
      setServices(FEDEX_DIRECT_SERVICES)
      setPackages(FEDEX_DIRECT_PACKAGES)
      return
    }
    if (form.carrierCode === 'ups_direct') {
      setServices(UPS_DIRECT_SERVICES)
      setPackages([{ code: 'package', name: 'Customer Supplied Package' }])
      return
    }
    setLoadingServices(true)
    setLoadingPackages(true)
    fetch(`/api/shipstation/carrier-services?carrierCode=${encodeURIComponent(form.carrierCode)}`)
      .then(r => r.ok ? r.json() : [])
      .then((d: { code: string; name: string }[]) => { if (Array.isArray(d)) setServices(d.map(s => ({ code: s.code, name: s.name }))) })
      .catch(() => {})
      .finally(() => setLoadingServices(false))
    fetch(`/api/shipstation/carrier-packages?carrierCode=${encodeURIComponent(form.carrierCode)}`)
      .then(r => r.ok ? r.json() : [])
      .then((d: { code: string; name: string }[]) => { if (Array.isArray(d)) setPackages(d.map(p => ({ code: p.code, name: p.name }))) })
      .catch(() => {})
      .finally(() => setLoadingPackages(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.carrierCode])

  function startCreate() { setForm(blankPreset); setEditing(null); setCreating(true); setErr(null) }
  function startEdit(p: ShippingPreset) {
    setForm({ name: p.name, carrierCode: p.carrierCode, serviceCode: p.serviceCode, packageCode: p.packageCode,
      weightValue: p.weightValue, weightUnit: p.weightUnit, dimLength: p.dimLength, dimWidth: p.dimWidth,
      dimHeight: p.dimHeight, dimUnit: p.dimUnit, confirmation: p.confirmation,
      insuredValue: p.insuredValue, insuranceProvider: p.insuranceProvider, upsCredentialId: p.upsCredentialId, isDefault: p.isDefault })
    setEditing(p); setCreating(false); setErr(null)
  }

  async function handleSave() {
    if (!form.name.trim() || !form.carrierCode.trim()) { setErr('Name and Carrier Code are required'); return }
    if (!form.weightValue || form.weightValue <= 0) { setErr('Weight must be greater than 0'); return }
    setSaving(true); setErr(null)
    try {
      const url    = editing ? `/api/shipping-presets/${editing.id}` : '/api/shipping-presets'
      const method = editing ? 'PUT' : 'POST'
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      setEditing(null); setCreating(false); loadPresets(); onChange()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to save') }
    finally { setSaving(false) }
  }

  async function handleDelete(p: ShippingPreset) {
    if (!confirm(`Delete preset "${p.name}"?`)) return
    try {
      const res = await fetch(`/api/shipping-presets/${p.id}`, { method: 'DELETE' })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error ?? `${res.status}`) }
      loadPresets(); onChange()
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to delete') }
  }

  const showForm = creating || editing !== null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
            <Package size={14} className="text-amazon-blue" /> Shipping Presets
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={14} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Preset list */}
          {!showForm && (
            <>
              {loading && <div className="flex items-center gap-2 text-xs text-gray-400 py-4"><RefreshCcw size={12} className="animate-spin" /> Loading…</div>}
              {!loading && presets.length === 0 && <p className="text-xs text-gray-400 italic py-4 text-center">No presets yet. Click "New Preset" to create one.</p>}
              {!loading && presets.length > 0 && (
                <div className="space-y-2">
                  {presets.map(p => (
                    <div key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-gray-200 hover:border-gray-300 bg-gray-50/60">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-gray-900">{p.name}</span>
                          {p.isDefault && <span className="text-[9px] bg-amazon-blue text-white px-1.5 py-px rounded font-medium">DEFAULT</span>}
                        </div>
                        <p className="text-[10px] text-gray-500 mt-0.5 font-mono">
                          {p.carrierCode}{p.serviceCode ? ` › ${p.serviceCode}` : ''} · {p.weightValue} {p.weightUnit}
                          {p.dimLength && p.dimWidth && p.dimHeight ? ` · ${p.dimLength}×${p.dimWidth}×${p.dimHeight} ${p.dimUnit}` : ''}
                          {p.confirmation && p.confirmation !== 'none' ? ` · ${p.confirmation}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => startEdit(p)} className="h-6 px-2 rounded text-[10px] border border-gray-300 text-gray-600 hover:bg-gray-100">Edit</button>
                        <button onClick={() => handleDelete(p)} className="h-6 px-2 rounded text-[10px] border border-red-200 text-red-600 hover:bg-red-50">Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <button onClick={startCreate} className="flex items-center gap-1.5 h-7 px-3 rounded border border-dashed border-amazon-blue text-amazon-blue text-xs hover:bg-blue-50 transition-colors">
                + New Preset
              </button>
            </>
          )}

          {/* Create / Edit form */}
          {showForm && (
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">{creating ? 'New Preset' : `Edit: ${editing?.name}`}</h4>
              {err && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={11} className="shrink-0 mt-px" />{err}</div>}
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Preset Name <span className="text-red-500">*</span></label>
                  <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue" placeholder="e.g. USPS Priority Small" />
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Carrier <span className="text-red-500">*</span></label>
                  <select value={form.carrierCode}
                    onChange={e => setForm(f => ({ ...f, carrierCode: e.target.value, serviceCode: null, packageCode: null, upsCredentialId: e.target.value === 'ups_direct' ? f.upsCredentialId : null }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:opacity-50"
                    disabled={loadingCarriers}>
                    <option value="">{loadingCarriers ? 'Loading carriers…' : '— Select carrier —'}</option>
                    {carriers.map(c => (
                      <option key={c.code} value={c.code}>
                        {`${c.name} (${c.code})`}
                      </option>
                    ))}
                  </select>
                </div>
                {form.carrierCode === 'ups_direct' && (
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">UPS API Account <span className="text-red-500">*</span></label>
                  <select value={form.upsCredentialId ?? ''}
                    onChange={e => setForm(f => ({ ...f, upsCredentialId: e.target.value || null }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:opacity-50"
                    disabled={loadingUpsAccounts}>
                    <option value="">{loadingUpsAccounts ? 'Loading UPS accounts…' : '— Select UPS account —'}</option>
                    {upsAccounts.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.nickname}{a.isDefault ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                  {upsAccounts.length === 0 && !loadingUpsAccounts && (
                    <p className="text-[10px] text-amber-600 mt-1">No UPS API accounts configured. Go to Settings → UPS to add one.</p>
                  )}
                </div>
                )}
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Service</label>
                  <select value={form.serviceCode ?? ''}
                    onChange={e => setForm(f => ({ ...f, serviceCode: e.target.value || null }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:opacity-50"
                    disabled={!form.carrierCode || loadingServices}>
                    <option value="">
                      {!form.carrierCode ? '— Select carrier first —' : loadingServices ? 'Loading…' : '— Cheapest available —'}
                    </option>
                    {services.map(s => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Package Type</label>
                  <select value={form.packageCode ?? ''}
                    onChange={e => { const pkg = e.target.value || null; const clearDims = form.carrierCode === 'fedex_direct' && pkg && pkg !== 'YOUR_PACKAGING'; setForm(f => ({ ...f, packageCode: pkg, ...(clearDims ? { dimLength: null, dimWidth: null, dimHeight: null } : {}) })) }}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue disabled:opacity-50"
                    disabled={!form.carrierCode || loadingPackages}>
                    <option value="">
                      {!form.carrierCode ? '— Select carrier first —' : loadingPackages ? 'Loading…' : '— None / default —'}
                    </option>
                    {packages.map(p => <option key={p.code} value={p.code}>{p.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Confirmation</label>
                  <select value={form.confirmation ?? 'none'} onChange={e => setForm(f => ({ ...f, confirmation: e.target.value === 'none' ? null : e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue">
                    {CONF_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                {/* Insurance */}
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Insurance</label>
                  <select value={form.insuranceProvider ?? ''} onChange={e => { const v = e.target.value || null; setForm(f => ({ ...f, insuranceProvider: v, insuredValue: v ? f.insuredValue : null })) }}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue">
                    <option value="">None</option>
                    <option value="parcelguard">ParcelGuard</option>
                    <option value="carrier">Carrier</option>
                  </select>
                </div>
                {form.insuranceProvider && (
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Declared Value ($)</label>
                  <input type="number" min={0.01} step={0.01} value={form.insuredValue ?? ''} placeholder="0.00"
                    onChange={e => setForm(f => ({ ...f, insuredValue: e.target.value ? parseFloat(e.target.value) : null }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                </div>
                )}
                {/* Weight */}
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Weight <span className="text-red-500">*</span></label>
                  <div className="flex gap-1">
                    <input type="number" min={0.1} step={0.1} value={form.weightValue}
                      onChange={e => setForm(f => ({ ...f, weightValue: parseFloat(e.target.value) || 0 }))}
                      className="flex-1 h-7 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <select value={form.weightUnit} onChange={e => setForm(f => ({ ...f, weightUnit: e.target.value }))}
                      className="h-7 rounded border border-gray-300 px-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue">
                      {WEIGHT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                {/* Dimensions — hidden for FedEx predefined packaging (dimensions provided by FedEx) */}
                {!(form.carrierCode === 'fedex_direct' && form.packageCode && form.packageCode !== 'YOUR_PACKAGING') && (
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Dimensions (L × W × H)</label>
                  <div className="flex gap-1 items-center">
                    <input type="number" min={0} step={0.1} placeholder="L" value={form.dimLength ?? ''}
                      onChange={e => setForm(f => ({ ...f, dimLength: e.target.value ? parseFloat(e.target.value) : null }))}
                      className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <span className="text-gray-400 text-xs">×</span>
                    <input type="number" min={0} step={0.1} placeholder="W" value={form.dimWidth ?? ''}
                      onChange={e => setForm(f => ({ ...f, dimWidth: e.target.value ? parseFloat(e.target.value) : null }))}
                      className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <span className="text-gray-400 text-xs">×</span>
                    <input type="number" min={0} step={0.1} placeholder="H" value={form.dimHeight ?? ''}
                      onChange={e => setForm(f => ({ ...f, dimHeight: e.target.value ? parseFloat(e.target.value) : null }))}
                      className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                    <select value={form.dimUnit} onChange={e => setForm(f => ({ ...f, dimUnit: e.target.value }))}
                      className="h-7 rounded border border-gray-300 px-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-amazon-blue">
                      {DIM_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                )}
                {form.carrierCode === 'fedex_direct' && form.packageCode && form.packageCode !== 'YOUR_PACKAGING' && (
                  <div className="col-span-2">
                    <p className="text-xs text-purple-600">Dimensions provided by FedEx packaging ({form.packageCode.replace(/FEDEX_/,'').replace(/_/g,' ')})</p>
                  </div>
                )}
                <div className="col-span-2 flex items-center gap-2">
                  <input type="checkbox" id="isDefault" checked={form.isDefault} onChange={e => setForm(f => ({ ...f, isDefault: e.target.checked }))}
                    className="rounded border-gray-300 text-amazon-blue focus:ring-amazon-blue" />
                  <label htmlFor="isDefault" className="text-xs text-gray-600">Set as default preset</label>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t shrink-0 flex justify-end gap-2">
          {showForm ? (
            <>
              <button onClick={() => { setEditing(null); setCreating(false); setErr(null) }} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Back</button>
              <button onClick={handleSave} disabled={saving} className="px-3 py-1.5 text-xs bg-amazon-blue text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5">
                {saving ? <><RefreshCcw size={11} className="animate-spin" /> Saving…</> : 'Save Preset'}
              </button>
            </>
          ) : (
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Close</button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Package Preset Management Modal ──────────────────────────────────────────

function PackagePresetManagementModal({ onClose, onChange }: {
  onClose: () => void
  onChange: () => void
}) {
  const [presets, setPresets]   = useState<PackagePreset[]>([])
  const [loading, setLoading]   = useState(true)
  const [editing, setEditing]   = useState<PackagePreset | null>(null)
  const [creating, setCreating] = useState(false)
  const [saving, setSaving]     = useState(false)
  const [err, setErr]           = useState<string | null>(null)

  const blank: Omit<PackagePreset, 'id'> = {
    name: '', packageCode: null,
    weightValue: 16, weightUnit: 'ounces', dimLength: null, dimWidth: null, dimHeight: null,
    dimUnit: 'inches', confirmation: null, isDefault: false,
  }
  const [form, setForm] = useState<Omit<PackagePreset, 'id'>>(blank)

  function load() {
    setLoading(true)
    fetch('/api/package-presets')
      .then(r => r.json()).then(d => setPresets(Array.isArray(d) ? d : []))
      .catch(() => {}).finally(() => setLoading(false))
  }

  useEffect(() => { load() }, [])

  function startCreate() { setForm(blank); setEditing(null); setCreating(true); setErr(null) }
  function startEdit(p: PackagePreset) {
    setForm({ name: p.name, packageCode: p.packageCode, weightValue: p.weightValue, weightUnit: p.weightUnit,
      dimLength: p.dimLength, dimWidth: p.dimWidth, dimHeight: p.dimHeight, dimUnit: p.dimUnit,
      confirmation: p.confirmation, isDefault: p.isDefault })
    setEditing(p); setCreating(false); setErr(null)
  }

  async function handleSave() {
    if (!form.name.trim())  { setErr('Name is required'); return }
    if (!form.weightValue || form.weightValue <= 0) { setErr('Weight must be > 0'); return }
    setSaving(true); setErr(null)
    try {
      const url    = editing ? `/api/package-presets/${editing.id}` : '/api/package-presets'
      const method = editing ? 'PUT' : 'POST'
      const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? `${res.status}`)
      setEditing(null); setCreating(false); load(); onChange()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to save') }
    finally { setSaving(false) }
  }

  async function handleDelete(p: PackagePreset) {
    if (!confirm(`Delete preset "${p.name}"?`)) return
    try {
      const res = await fetch(`/api/package-presets/${p.id}`, { method: 'DELETE' })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error ?? `${res.status}`) }
      load(); onChange()
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to delete') }
  }

  const showForm = creating || editing !== null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
            <Package size={14} className="text-emerald-600" /> Package Presets
            <span className="text-[10px] font-normal text-gray-400 ml-1">— carrier-agnostic rate shop</span>
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={14} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {!showForm && (
            <>
              {loading && <div className="flex items-center gap-2 text-xs text-gray-400 py-4"><RefreshCcw size={12} className="animate-spin" /> Loading…</div>}
              {!loading && presets.length === 0 && <p className="text-xs text-gray-400 italic py-4 text-center">No package presets yet. Click "New Preset" to create one.</p>}
              {!loading && presets.length > 0 && (
                <div className="space-y-2">
                  {presets.map(p => (
                    <div key={p.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-gray-200 hover:border-gray-300 bg-gray-50/60">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-gray-900">{p.name}</span>
                          {p.isDefault && <span className="text-[9px] bg-emerald-600 text-white px-1.5 py-px rounded font-medium">DEFAULT</span>}
                        </div>
                        <p className="text-[10px] text-gray-500 mt-0.5 font-mono">
                          {p.weightValue} {p.weightUnit}
                          {p.dimLength && p.dimWidth && p.dimHeight ? ` · ${p.dimLength}×${p.dimWidth}×${p.dimHeight} ${p.dimUnit}` : ''}
                          {p.packageCode ? ` · ${p.packageCode}` : ''}
                          {p.confirmation && p.confirmation !== 'none' ? ` · ${p.confirmation}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => startEdit(p)} className="h-6 px-2 rounded text-[10px] border border-gray-300 text-gray-600 hover:bg-gray-100">Edit</button>
                        <button onClick={() => handleDelete(p)} className="h-6 px-2 rounded text-[10px] border border-red-200 text-red-600 hover:bg-red-50">Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <button onClick={startCreate} className="flex items-center gap-1.5 h-7 px-3 rounded border border-dashed border-emerald-600 text-emerald-600 text-xs hover:bg-emerald-50 transition-colors">
                + New Preset
              </button>
            </>
          )}

          {showForm && (
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-gray-700 uppercase tracking-wide">{creating ? 'New Package Preset' : `Edit: ${editing?.name}`}</h4>
              {err && <div className="flex items-start gap-2 p-2 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={11} className="shrink-0 mt-px" />{err}</div>}
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Preset Name <span className="text-red-500">*</span></label>
                  <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500" placeholder="e.g. Small Box" />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Package Type</label>
                  <select value={form.packageCode ?? ''} onChange={e => setForm(f => ({ ...f, packageCode: e.target.value || null }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                    <option value="">— Select package type —</option>
                    <optgroup label="Standard">
                      <option value="package">Package</option>
                    </optgroup>
                    <optgroup label="USPS">
                      <option value="small_flat_rate_box">Small Flat Rate Box</option>
                      <option value="medium_flat_rate_box">Medium Flat Rate Box</option>
                      <option value="large_flat_rate_box">Large Flat Rate Box</option>
                      <option value="flat_rate_envelope">Flat Rate Envelope</option>
                      <option value="legal_flat_rate_envelope">Legal Flat Rate Envelope</option>
                      <option value="padded_flat_rate_envelope">Padded Flat Rate Envelope</option>
                      <option value="regional_rate_box_a">Regional Rate Box A</option>
                      <option value="regional_rate_box_b">Regional Rate Box B</option>
                      <option value="large_envelope_or_flat">Large Envelope / Flat</option>
                      <option value="thick_envelope">Thick Envelope</option>
                    </optgroup>
                    <optgroup label="FedEx">
                      <option value="FEDEX_ENVELOPE">FedEx Envelope</option>
                      <option value="FEDEX_PAK">FedEx Pak</option>
                      <option value="FEDEX_SMALL_BOX">FedEx Small Box</option>
                      <option value="FEDEX_MEDIUM_BOX">FedEx Medium Box</option>
                      <option value="FEDEX_LARGE_BOX">FedEx Large Box</option>
                      <option value="FEDEX_EXTRA_LARGE_BOX">FedEx Extra Large Box</option>
                      <option value="FEDEX_TUBE">FedEx Tube</option>
                    </optgroup>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Confirmation</label>
                  <select value={form.confirmation ?? 'none'} onChange={e => setForm(f => ({ ...f, confirmation: e.target.value === 'none' ? null : e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                    {CONF_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Weight <span className="text-red-500">*</span></label>
                  <div className="flex gap-1">
                    <input type="number" min={0.1} step={0.1} value={form.weightValue}
                      onChange={e => setForm(f => ({ ...f, weightValue: parseFloat(e.target.value) || 0 }))}
                      className="flex-1 h-7 rounded border border-gray-300 px-2 text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500" />
                    <select value={form.weightUnit} onChange={e => setForm(f => ({ ...f, weightUnit: e.target.value }))}
                      className="h-7 rounded border border-gray-300 px-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                      {WEIGHT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                <div className="col-span-2">
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Dimensions (L × W × H)</label>
                  <div className="flex gap-1 items-center">
                    {(['dimLength', 'dimWidth', 'dimHeight'] as const).map((dim, i) => (
                      <>
                        {i > 0 && <span key={`sep-${dim}`} className="text-gray-400 text-xs">×</span>}
                        <input key={dim} type="number" min={0} step={0.1} placeholder={['L','W','H'][i]} value={(form[dim] as number | null) ?? ''}
                          onChange={e => setForm(f => ({ ...f, [dim]: e.target.value ? parseFloat(e.target.value) : null }))}
                          className="w-16 h-7 rounded border border-gray-300 px-2 text-xs text-center focus:outline-none focus:ring-1 focus:ring-emerald-500" />
                      </>
                    ))}
                    <select value={form.dimUnit} onChange={e => setForm(f => ({ ...f, dimUnit: e.target.value }))}
                      className="h-7 rounded border border-gray-300 px-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500">
                      {DIM_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                    </select>
                  </div>
                </div>
                <div className="col-span-2 flex items-center gap-2">
                  <input type="checkbox" id="pkgIsDefault" checked={form.isDefault} onChange={e => setForm(f => ({ ...f, isDefault: e.target.checked }))}
                    className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500" />
                  <label htmlFor="pkgIsDefault" className="text-xs text-gray-600">Set as default package preset</label>
                </div>
              </div>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t shrink-0 flex justify-end gap-2">
          {showForm ? (
            <>
              <button onClick={() => { setEditing(null); setCreating(false); setErr(null) }} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Back</button>
              <button onClick={handleSave} disabled={saving} className="px-3 py-1.5 text-xs bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
                {saving ? <><RefreshCcw size={11} className="animate-spin" /> Saving…</> : 'Save Preset'}
              </button>
            </>
          ) : (
            <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Close</button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Label Batch types ────────────────────────────────────────────────────────

interface LabelBatchItemStatus {
  id: string
  orderId: string
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  error: string | null
  order: { amazonOrderId: string; olmNumber: number | null; shipToName: string | null; shipToCity: string | null; shipToState: string | null; presetRateService: string | null; presetRateCarrier: string | null; trackingNumber: string | null }
}

interface LabelBatchPollData {
  id: string
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  isTest: boolean
  totalOrders: number
  completed: number
  failed: number
  completedAt: string | null
  items: LabelBatchItemStatus[]
}

// ─── BatchHistoryModal ────────────────────────────────────────────────────────

interface BatchHistoryItem {
  id: string
  orderId: string
  status: string
  error: string | null
  order: { amazonOrderId: string; olmNumber: number | null }
}

interface BatchHistoryEntry {
  id: string
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  isTest: boolean
  totalOrders: number
  completed: number
  failed: number
  createdAt: string
  completedAt: string | null
  items: BatchHistoryItem[]
}

const BATCH_STATUS_BADGE: Record<string, string> = {
  PENDING:   'bg-gray-100 text-gray-600',
  RUNNING:   'bg-blue-100 text-blue-700',
  COMPLETED: 'bg-green-100 text-green-700',
  FAILED:    'bg-red-100 text-red-700',
}

function BatchHistoryModal({ onClose }: { onClose: () => void }) {
  const [batches, setBatches]     = useState<BatchHistoryEntry[]>([])
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // Printable labels for a (closed) batch, fetched on demand and cached per batch.
  const [labelCache, setLabelCache] = useState<Record<string, { orderId: string; labelData: string; labelFormat: string }[]>>({})
  const [busyBatch, setBusyBatch] = useState<string | null>(null)

  const fetchBatchLabels = async (batchId: string) => {
    if (labelCache[batchId]) return labelCache[batchId]
    const r = await fetch(`/api/orders/label-batch/${batchId}/labels`)
    const d = await r.json()
    if (!r.ok) throw new Error(d.error ?? 'Failed to load labels')
    const labels = (d.labels ?? []) as { orderId: string; labelData: string; labelFormat: string }[]
    setLabelCache(prev => ({ ...prev, [batchId]: labels }))
    return labels
  }

  async function downloadAllLabels(batchId: string) {
    setBusyBatch(batchId); setError(null)
    try {
      const labels = await fetchBatchLabels(batchId)
      if (labels.length === 0) { setError('No completed labels in this batch to download'); return }
      for (const l of labels) downloadLabelData(l.labelData, l.labelFormat, `label-${l.orderId}`)
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed to load labels') }
    finally { setBusyBatch(null) }
  }

  function openLabelBlob(labelData: string, labelFormat: string) {
    const bytes = Uint8Array.from(atob(labelData), c => c.charCodeAt(0))
    const mime = labelFormat === 'pdf' ? 'application/pdf' : labelFormat === 'zpl' ? 'application/octet-stream' : 'image/png'
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
    window.open(url, '_blank')
  }

  async function toggleExpand(batchId: string) {
    const next = expandedId === batchId ? null : batchId
    setExpandedId(next)
    if (next && !labelCache[batchId]) { try { await fetchBatchLabels(batchId) } catch { /* surfaced via download */ } }
  }

  useEffect(() => {
    fetch('/api/orders/label-batch')
      .then(r => r.ok ? r.json() : r.json().then((j: { error?: string }) => Promise.reject(new Error(j.error ?? String(r.status)))))
      .then((data: BatchHistoryEntry[]) => setBatches(data))
      .catch(e => setError(e instanceof Error ? e.message : 'Failed to load history'))
      .finally(() => setLoading(false))
  }, [])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
            <History size={14} className="text-indigo-600" /> Label Batch History
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-gray-400">
              <RefreshCcw size={13} className="animate-spin" /> Loading…
            </div>
          )}
          {error && (
            <div className="flex items-center gap-2 px-5 py-4 text-sm text-red-600">
              <AlertCircle size={13} /> {error}
            </div>
          )}
          {!loading && !error && batches.length === 0 && (
            <div className="text-center py-12 text-sm text-gray-400">No batches yet.</div>
          )}
          {!loading && batches.map(batch => {
            const isExpanded = expandedId === batch.id
            const hasFailures = batch.failed > 0
            const isRunning = batch.status === 'RUNNING' || batch.status === 'PENDING'
            return (
              <div key={batch.id} className="border-b last:border-0">
                {/* Batch row */}
                <div className="flex items-center gap-3 px-5 py-3 hover:bg-gray-50">
                  {/* Status badge */}
                  <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide shrink-0 ${BATCH_STATUS_BADGE[batch.status] ?? 'bg-gray-100 text-gray-600'}`}>
                    {isRunning && <RefreshCcw size={9} className="animate-spin mr-1" />}
                    {batch.status}
                  </span>

                  {/* Date */}
                  <span className="text-xs text-gray-500 shrink-0">
                    {new Date(batch.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                    {' '}
                    {new Date(batch.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                  </span>

                  {/* Counts */}
                  <span className="text-xs text-gray-700 flex items-center gap-1">
                    <CheckCircle2 size={11} className="text-green-500" />
                    {batch.completed}/{batch.totalOrders} labels
                  </span>
                  {hasFailures && (
                    <span className="text-xs text-red-600 font-medium flex items-center gap-1">
                      <AlertCircle size={11} /> {batch.failed} failed
                    </span>
                  )}
                  {batch.isTest && (
                    <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded font-semibold">TEST</span>
                  )}
                  {batch.completedAt && (
                    <span className="text-[10px] text-gray-400 ml-auto shrink-0">
                      {Math.round((new Date(batch.completedAt).getTime() - new Date(batch.createdAt).getTime()) / 1000)}s
                    </span>
                  )}

                  {/* View/print labels for this (closed) batch */}
                  {batch.completed > 0 && (
                    <button
                      type="button"
                      onClick={() => downloadAllLabels(batch.id)}
                      disabled={busyBatch === batch.id}
                      className={`${batch.completedAt ? '' : 'ml-auto'} shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold text-indigo-600 border border-indigo-200 hover:bg-indigo-50 disabled:opacity-50`}
                      title="Download every label in this batch"
                    >
                      {busyBatch === batch.id ? <RefreshCcw size={10} className="animate-spin" /> : <Download size={10} />}
                      Labels
                    </button>
                  )}

                  {/* Expand toggle */}
                  <button
                    type="button"
                    onClick={() => toggleExpand(batch.id)}
                    className={`${(!batch.completedAt && batch.completed === 0) ? 'ml-auto' : ''} shrink-0 p-1 rounded text-gray-400 hover:text-gray-600 hover:bg-gray-100`}
                    title={isExpanded ? 'Collapse' : 'Show orders'}
                  >
                    {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                </div>

                {/* Expanded items */}
                {isExpanded && (
                  <div className="bg-gray-50 border-t px-5 py-2 space-y-1">
                    {batch.items.map(item => (
                      <div key={item.id} className="flex items-center gap-2 text-xs py-0.5">
                        <span className={`w-16 shrink-0 font-semibold ${
                          item.status === 'COMPLETED' ? 'text-green-600' :
                          item.status === 'FAILED'    ? 'text-red-600'   :
                          item.status === 'RUNNING'   ? 'text-blue-600'  :
                          'text-gray-400'
                        }`}>
                          {item.status}
                        </span>
                        <span className="font-mono text-gray-700">
                          {item.order.olmNumber != null ? `OLM-${item.order.olmNumber}` : item.order.amazonOrderId}
                        </span>
                        {item.error && (
                          <span className="text-red-500 truncate" title={item.error}>— {item.error}</span>
                        )}
                        {item.status === 'COMPLETED' && (() => {
                          const l = labelCache[batch.id]?.find(x => x.orderId === item.orderId)
                          return l ? (
                            <button
                              type="button"
                              onClick={() => openLabelBlob(l.labelData, l.labelFormat)}
                              className="ml-auto shrink-0 inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800"
                              title="Open this label"
                            >
                              <Eye size={12} /> Label
                            </button>
                          ) : null
                        })()}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t shrink-0 flex justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Batch Progress Bar ──────────────────────────────────────────────────────
// A live "equalizer" strip: one segment per order that flips green as its label
// is created (red on failure, indigo-pulsing while running). For very large
// batches it falls back to a single gradient fill bar.

function BatchProgressBar({ items, completed, failed, total }: { items: LabelBatchItemStatus[]; completed: number; failed: number; total: number }) {
  const done = completed + failed
  const isDone = done >= total && total > 0
  const useSegments = total > 0 && total <= 120 && items.length === total
  const completedPct = total > 0 ? (completed / total) * 100 : 0
  const failedPct = total > 0 ? (failed / total) * 100 : 0
  const fillGrad = isDone
    ? failed > 0 ? 'from-amber-400 to-amber-500' : 'from-emerald-400 to-emerald-500'
    : 'from-indigo-500 to-violet-500'

  if (useSegments) {
    return (
      <div className="flex items-stretch gap-[2px] h-2.5">
        {items.map(it => (
          <div key={it.id} title={it.order.olmNumber ? `OLM-${it.order.olmNumber}` : it.order.amazonOrderId}
            className={clsx('flex-1 rounded-[2px] transition-colors duration-300',
              it.status === 'COMPLETED' ? 'bg-emerald-500'
              : it.status === 'FAILED' ? 'bg-red-500'
              : it.status === 'RUNNING' ? 'bg-indigo-500 animate-pulse'
              : 'bg-gray-200 dark:bg-gray-700')} />
        ))}
      </div>
    )
  }
  return (
    <div className="relative h-2.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
      <div className={clsx('absolute inset-y-0 left-0 bg-gradient-to-r rounded-full transition-all duration-500', fillGrad, !isDone && 'animate-pulse')} style={{ width: `${completedPct}%` }} />
      {failed > 0 && <div className="absolute inset-y-0 bg-red-500/80" style={{ left: `${completedPct}%`, width: `${failedPct}%` }} />}
    </div>
  )
}

// ─── Batch item status config ────────────────────────────────────────────────

const ITEM_STATUS_CONFIG: Record<string, { label: string; bg: string; text: string; icon?: 'spin' | 'check' | 'x' }> = {
  PENDING:   { label: 'Queued',     bg: 'bg-gray-50',   text: 'text-gray-500' },
  RUNNING:   { label: 'Processing', bg: 'bg-blue-50',   text: 'text-blue-700', icon: 'spin' },
  COMPLETED: { label: 'Success',    bg: 'bg-green-50',  text: 'text-green-700', icon: 'check' },
  FAILED:    { label: 'Error',      bg: 'bg-red-50',    text: 'text-red-700', icon: 'x' },
}

// ─── ShippingBatchesView ─────────────────────────────────────────────────────
// Live "Shipping Batches" tab: lists label batches with real-time progress.
// Actively-processing batches (PENDING/RUNNING) are pinned to the top with a
// progress bar and per-order status; completed/failed batches follow as history.

interface BatchListEntry {
  id: string
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
  isTest: boolean
  totalOrders: number
  completed: number
  failed: number
  createdAt: string
  completedAt: string | null
  items: { id: string; orderId: string; status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'; error: string | null; order: { amazonOrderId: string; olmNumber: number | null } }[]
  /** Set when the Auto Process cycle started this batch (null for manual batches). */
  autoProcessRun?: AutoProcessRunBrief | null
}

const BATCH_STATUS_PILL: Record<BatchListEntry['status'], { label: string; cls: string }> = {
  PENDING:   { label: 'Queued',     cls: 'bg-gray-100 text-gray-600' },
  RUNNING:   { label: 'Processing', cls: 'bg-indigo-100 text-indigo-700' },
  COMPLETED: { label: 'Completed',  cls: 'bg-emerald-100 text-emerald-700' },
  FAILED:    { label: 'Failed',     cls: 'bg-red-100 text-red-700' },
}

function fmtBatchTime(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function BatchCard({ b, expanded, onToggle, onResume, resuming }: {
  b: BatchListEntry; expanded: boolean; onToggle: () => void; onResume: () => void; resuming: boolean
}) {
  const isActive = b.status === 'PENDING' || b.status === 'RUNNING'
  const done = b.completed + b.failed
  const pill = BATCH_STATUS_PILL[b.status]
  const auto = b.autoProcessRun ?? null
  return (
    <div className={clsx('rounded-lg border bg-white', isActive ? 'border-indigo-200 shadow-sm' : auto ? 'border-amber-200' : 'border-gray-200')}>
      <div className={clsx('flex items-center gap-2 px-3 py-2', auto && 'flex-wrap')}>
        {b.status === 'RUNNING' ? <RefreshCcw size={14} className="animate-spin text-indigo-500 shrink-0" />
          : b.status === 'COMPLETED' ? <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
          : b.status === 'FAILED' ? <XCircle size={14} className="text-red-500 shrink-0" />
          : <Clock size={14} className="text-gray-400 shrink-0" />}
        <span className={clsx('text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full', pill.cls)}>{pill.label}</span>
        {auto && <AutoProcessedBadge />}
        {b.isTest && <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-amber-600"><FlaskConical size={10} /> Test</span>}
        <span className="text-[11px] text-gray-500">{fmtBatchTime(b.createdAt)}</span>
        <span className="ml-auto text-xs font-semibold tabular-nums text-gray-700">
          {done}/{b.totalOrders}
          {b.failed > 0 && <span className="text-red-600"> · {b.failed} failed</span>}
        </span>
        <button onClick={onToggle} className="p-0.5 text-gray-400 hover:text-gray-700">
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>
      <div className="px-3 pb-2">
        <BatchProgressBar items={b.items as unknown as LabelBatchItemStatus[]} completed={b.completed} failed={b.failed} total={b.totalOrders} />
      </div>
      {isActive && (
        <div className="px-3 pb-2 flex items-center gap-2">
          <button onClick={onResume} disabled={resuming}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:text-indigo-800 disabled:opacity-50">
            <RefreshCcw size={11} className={clsx(resuming && 'animate-spin')} /> {resuming ? 'Resuming…' : 'Resume / unstick'}
          </button>
          <span className="text-[10px] text-gray-400">Batches continue automatically; use this only if one looks stalled.</span>
        </div>
      )}
      {!isActive && b.status === 'COMPLETED' && (
        <div className="px-3 pb-2">
          <a href={`/api/orders/label-batch/${b.id}/labels`} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 hover:text-emerald-900">
            <Printer size={11} /> Download labels PDF
          </a>
        </div>
      )}
      {auto && <AutoProcessBatchSummary run={auto} batch={b} />}
      {expanded && (
        <div className="border-t border-gray-100 max-h-72 overflow-y-auto divide-y divide-gray-50">
          {b.items.map(it => {
            const cfg = ITEM_STATUS_CONFIG[it.status]
            return (
              <div key={it.id} className="flex items-center gap-2 px-3 py-1.5 text-[11px]">
                <span className="shrink-0">
                  {cfg?.icon === 'spin' ? <Loader2 size={12} className="animate-spin text-blue-500" />
                    : cfg?.icon === 'check' ? <CheckCircle2 size={12} className="text-green-500" />
                    : cfg?.icon === 'x' ? <XCircle size={12} className="text-red-500" />
                    : <Clock size={12} className="text-gray-300" />}
                </span>
                <span className="font-mono text-gray-600 shrink-0">{it.order.olmNumber ? `OLM-${it.order.olmNumber}` : it.order.amazonOrderId}</span>
                <span className={clsx('ml-auto shrink-0 font-medium', cfg?.text ?? 'text-gray-500')}>{cfg?.label ?? it.status}</span>
                {it.error && <span className="text-red-500 truncate max-w-[40%]" title={it.error}>{it.error}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function ShippingBatchesView({ onActiveCount }: { onActiveCount: (n: number) => void }) {
  const [batches, setBatches] = useState<BatchListEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [resuming, setResuming] = useState<string | null>(null)
  // Auto Process cycles that started no label batch (own section below).
  const [autoRuns, setAutoRuns] = useState<AutoProcessRunBrief[]>([])
  const [showAllRuns, setShowAllRuns] = useState(false)

  useEffect(() => {
    const loadRuns = () => {
      fetch('/api/auto-process/runs?limit=30')
        .then(r => (r.ok ? r.json() : null))
        .then((data: AutoProcessRunBrief[] | null) => { if (Array.isArray(data)) setAutoRuns(data) })
        .catch(() => {})
    }
    loadRuns()
    const id = setInterval(loadRuns, 15000)
    return () => clearInterval(id)
  }, [])

  const load = useCallback(() => {
    fetch('/api/orders/label-batch')
      .then(r => (r.ok ? r.json() : []))
      .then((data: BatchListEntry[]) => {
        const list = Array.isArray(data) ? data : []
        setBatches(list)
        onActiveCount(list.filter(b => b.status === 'PENDING' || b.status === 'RUNNING').length)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [onActiveCount])

  useEffect(() => {
    load()
    const id = setInterval(load, 3000)
    return () => clearInterval(id)
  }, [load])

  const resume = async (batchId: string) => {
    setResuming(batchId)
    try {
      await fetch('/api/orders/label-batch/continue', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batchId }),
      })
    } catch { /* best-effort */ } finally {
      load()
      setTimeout(() => setResuming(null), 1500)
    }
  }

  const toggle = (id: string) => setExpanded(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  const active = batches.filter(b => b.status === 'PENDING' || b.status === 'RUNNING')
  const recent = batches.filter(b => b.status === 'COMPLETED' || b.status === 'FAILED').slice(0, 30)

  return (
    <div className="flex-1 overflow-auto bg-gray-50 px-4 py-4">
      {loading && batches.length === 0 ? (
        <div className="flex items-center justify-center gap-2 text-sm text-gray-500 py-16">
          <Loader2 size={16} className="animate-spin" /> Loading shipping batches…
        </div>
      ) : batches.length === 0 && autoRuns.length === 0 ? (
        <div className="text-center py-16">
          <Tag size={28} className="mx-auto text-gray-300 mb-2" />
          <p className="text-sm font-medium text-gray-600">No shipping batches yet.</p>
          <p className="text-xs text-gray-400 mt-0.5">Label batches you run from the Unshipped tab will appear here with live progress.</p>
        </div>
      ) : (
        <div className="max-w-3xl mx-auto space-y-4">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Active</h3>
              {active.length > 0 && <span className="text-[10px] font-semibold text-indigo-600">{active.length} processing</span>}
            </div>
            {active.length === 0 ? (
              <p className="text-xs text-gray-400 italic">No batches currently processing.</p>
            ) : (
              <div className="space-y-2">
                {active.map(b => (
                  <BatchCard key={b.id} b={b} expanded={expanded.has(b.id)} onToggle={() => toggle(b.id)}
                    onResume={() => resume(b.id)} resuming={resuming === b.id} />
                ))}
              </div>
            )}
          </div>

          {recent.length > 0 && (
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">Recent</h3>
              <div className="space-y-2">
                {recent.map(b => (
                  <BatchCard key={b.id} b={b} expanded={expanded.has(b.id)} onToggle={() => toggle(b.id)}
                    onResume={() => resume(b.id)} resuming={resuming === b.id} />
                ))}
              </div>
            </div>
          )}

          {autoRuns.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-0.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500 flex items-center gap-1">
                  <Zap size={11} className="fill-amber-400 text-amber-600" /> Auto Processed runs — no label batch
                </h3>
              </div>
              <p className="text-[10px] text-gray-400 mb-2">Auto Process cycles that did not start a label batch (nothing qualified, refresh failed, or stopped). Cycles that did start one are shown on that batch&apos;s card.</p>
              <div className="space-y-2">
                {(showAllRuns ? autoRuns : autoRuns.slice(0, 8)).map(r => <AutoProcessRunCard key={r.id} run={r} />)}
              </div>
              {autoRuns.length > 8 && (
                <button type="button" onClick={() => setShowAllRuns(v => !v)}
                  className="mt-2 text-[11px] font-medium text-amber-700 hover:text-amber-900">
                  {showAllRuns ? 'Show fewer' : `Show all ${autoRuns.length}`}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── LabelBatchModal ─────────────────────────────────────────────────────────

interface LabelBatchModalProps {
  orders: Order[]
  batchEligible: string[]
  skippedCount: number
  existingBatchId?: string | null
  onClose: () => void
  onBatchCreated: (batchId: string) => void
  onBatchComplete: () => void
}

function LabelBatchModal({ orders, batchEligible, skippedCount, existingBatchId, onClose, onBatchCreated, onBatchComplete }: LabelBatchModalProps) {
  // Phase: 'confirm' | 'processing' | 'done'
  const [phase, setPhase] = useState<'confirm' | 'processing' | 'done'>(existingBatchId ? 'processing' : 'confirm')
  const isTest = false
  const [createErr, setCreateErr] = useState<string | null>(null)
  const [batchId, setBatchId] = useState<string | null>(existingBatchId ?? null)
  const [pollData, setPollData] = useState<LabelBatchPollData | null>(null)
  const [expanded, setExpanded] = useState(false)   // docked-bar detail view
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)  // dragged position (null = default bottom-right)
  const barRef = useRef<HTMLDivElement>(null)

  // Build shipping method breakdown from eligible orders
  const methodBreakdown = useMemo(() => {
    const groups: Record<string, { carrier: string; service: string; count: number; totalCost: number }> = {}
    for (const id of batchEligible) {
      const o = orders.find(x => x.id === id)
      if (!o) continue
      const carrier = o.presetRateCarrier ?? 'Unknown'
      const service = o.presetRateService ?? 'Unknown'
      const key = `${carrier}|${service}`
      if (!groups[key]) groups[key] = { carrier, service, count: 0, totalCost: 0 }
      groups[key].count++
      groups[key].totalCost += parseFloat(o.presetRateAmount ?? '0')
    }
    return Object.values(groups).sort((a, b) => b.count - a.count)
  }, [batchEligible, orders])

  const totalEstCost = methodBreakdown.reduce((s, m) => s + m.totalCost, 0)

  // Confirm → create batch
  async function handleConfirm() {
    setCreateErr(null)
    try {
      const data = await apiPost<{ batchId: string; totalOrders: number; skipped: number }>(
        '/api/orders/label-batch',
        { orderIds: batchEligible, isTest },
      )
      setBatchId(data.batchId)
      setPhase('processing')
      onBatchCreated(data.batchId)

      // Trigger batch processing in a separate long-running function invocation.
      // This fetch keeps the /continue endpoint alive for up to 5 min; we don't
      // await the result — the polling loop below tracks progress.
      fetch('/api/orders/label-batch/continue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchId: data.batchId }),
      }).catch(() => { /* polling will detect stale batch */ })
    } catch (e) {
      setCreateErr(e instanceof Error ? e.message : 'Failed to create batch')
    }
  }

  // Poll batch progress — also re-triggers processing if the function timed out
  useEffect(() => {
    if (phase !== 'processing' || !batchId) return
    let stopped = false
    let lastProgress = 0    // completed + failed at last poll
    let stallCount   = 0    // consecutive polls with no progress

    async function poll() {
      try {
        const res = await fetch(`/api/orders/label-batch/${batchId}`)
        if (!res.ok) return
        const batch: LabelBatchPollData = await res.json()
        setPollData(batch)

        if (batch.status === 'COMPLETED' || batch.status === 'FAILED') {
          stopped = true
          setPhase('done')
          onBatchComplete()
          return
        }

        // Detect stall: if RUNNING but no progress for 3 consecutive polls (~6s),
        // re-trigger processing (the previous function likely timed out)
        const currentProgress = batch.completed + batch.failed
        if (batch.status === 'RUNNING' && currentProgress === lastProgress && currentProgress < batch.totalOrders) {
          stallCount++
          if (stallCount >= 8) {
            console.log('[LabelBatch] stall detected at %d/%d, re-triggering', currentProgress, batch.totalOrders)
            stallCount = 0
            fetch('/api/orders/label-batch/continue', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ batchId }),
            }).catch(() => {})
          }
        } else {
          stallCount = 0
        }
        lastProgress = currentProgress
      } catch { /* transient */ }
    }

    poll()
    const interval = setInterval(() => { if (!stopped) poll() }, 2000)
    return () => { stopped = true; clearInterval(interval) }
  }, [phase, batchId])

  const completed = pollData?.completed ?? 0
  const failed = pollData?.failed ?? 0
  const total = pollData?.totalOrders ?? batchEligible.length
  // ── Confirm phase — a centered modal (a deliberate pre-flight decision). ──────
  if (phase === 'confirm') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden max-h-[90vh] flex flex-col">
          <div className="flex items-center justify-between px-5 py-3.5 border-b bg-gray-50">
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2">
              <Tag size={14} className="text-indigo-600" /> Create Label Batch
            </h3>
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
          </div>

          <div className="px-5 py-4 space-y-4">
            <p className="text-sm text-gray-700">
              Purchase labels for{' '}
              <strong className="text-indigo-700">{batchEligible.length} order{batchEligible.length !== 1 ? 's' : ''}</strong>.
              The batch will process on the server — it shows as a bar you can dismiss any time.
            </p>

            {skippedCount > 0 && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                <AlertTriangle size={12} className="shrink-0 mt-0.5" />
                {skippedCount} order{skippedCount !== 1 ? 's' : ''} have no captured rate and will be skipped.
              </div>
            )}

            <div>
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-gray-400 mb-1.5">Shipping Method Breakdown</h4>
              <div className="border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 text-gray-500">
                      <th className="text-left px-3 py-1.5 font-semibold">Carrier</th>
                      <th className="text-left px-3 py-1.5 font-semibold">Service</th>
                      <th className="text-right px-3 py-1.5 font-semibold">Labels</th>
                      <th className="text-right px-3 py-1.5 font-semibold">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {methodBreakdown.map((m, i) => (
                      <tr key={i} className="hover:bg-gray-50">
                        <td className="px-3 py-1.5 font-medium text-gray-800">{m.carrier}</td>
                        <td className="px-3 py-1.5 text-gray-600">{m.service}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-medium text-gray-800">{m.count}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-gray-600">${m.totalCost.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-gray-50 font-semibold text-gray-800">
                      <td colSpan={2} className="px-3 py-1.5">Total</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{batchEligible.length}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">${totalEstCost.toFixed(2)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            {createErr && (
              <div className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
                <AlertCircle size={12} className="shrink-0 mt-0.5" />
                {createErr}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button onClick={onClose} className="px-3.5 py-2 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">Cancel</button>
              <button onClick={handleConfirm} className="px-3.5 py-2 text-xs bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 font-medium flex items-center gap-1.5">
                <Tag size={11} /> Confirm &amp; Purchase
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ── Processing / Done — a draggable docked bar (click to expand detail). ──────
  const pct = total > 0 ? Math.round(((completed + failed) / total) * 100) : 0
  const isDone = phase === 'done'

  // Drag the whole bar; a click that didn't move toggles the detail view.
  function onHandlePointerDown(e: React.PointerEvent) {
    const rect = barRef.current?.getBoundingClientRect()
    if (!rect) return
    const startX = e.clientX, startY = e.clientY
    const origX = rect.left, origY = rect.top
    const w = rect.width, h = rect.height
    let moved = false
    function move(ev: PointerEvent) {
      const dx = ev.clientX - startX, dy = ev.clientY - startY
      if (!moved && Math.abs(dx) + Math.abs(dy) > 4) moved = true
      if (moved) {
        setPos({
          x: Math.min(Math.max(8, origX + dx), window.innerWidth - w - 8),
          y: Math.min(Math.max(8, origY + dy), window.innerHeight - h - 8),
        })
      }
    }
    function up() {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (!moved) setExpanded(x => !x)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div
      ref={barRef}
      className={clsx('fixed z-50', !pos && 'bottom-4 right-4', expanded ? 'w-[min(96vw,760px)]' : 'w-[min(94vw,460px)]')}
      style={pos ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' } : undefined}
    >
      <div className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-2xl overflow-hidden">
        <div className="flex items-start gap-2 px-4 py-3">
          <div onPointerDown={onHandlePointerDown} className="flex-1 min-w-0 text-left cursor-grab active:cursor-grabbing select-none touch-none">
            <div className="flex items-center gap-2">
              <GripVertical size={14} className="text-gray-300 shrink-0 -ml-1" />
              {isDone
                ? (failed > 0 ? <AlertTriangle size={15} className="text-amber-500 shrink-0" /> : <CheckCircle2 size={15} className="text-emerald-500 shrink-0" />)
                : <Loader2 size={15} className="text-indigo-500 animate-spin shrink-0" />}
              <span className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                {isDone ? (failed > 0 ? 'Batch complete — errors' : 'Batch complete') : 'Purchasing labels…'}
              </span>
              {pollData?.isTest && <span className="bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded text-[9px] font-semibold">TEST</span>}
              <span className="ml-auto text-xs font-semibold tabular-nums text-gray-500 shrink-0">{completed + failed}/{total} · {pct}%</span>
              {expanded ? <ChevronDown size={15} className="text-gray-400 shrink-0" /> : <ChevronUp size={15} className="text-gray-400 shrink-0" />}
            </div>
            <div className="mt-2"><BatchProgressBar items={pollData?.items ?? []} completed={completed} failed={failed} total={total} /></div>
            <div className="mt-1.5 flex items-center gap-3 text-[11px]">
              <span className="text-emerald-600 font-medium">{completed} done</span>
              {failed > 0 && <span className="text-red-600 font-medium">{failed} failed</span>}
              {!isDone && <span className="text-gray-400">drag to move · click for detail</span>}
            </div>
          </div>
          <button onClick={onClose} title={isDone ? 'Close' : 'Dismiss (batch keeps running)'} className="text-gray-400 hover:text-gray-600 shrink-0"><X size={15} /></button>
        </div>

        {expanded && pollData && (
          <div className="border-t border-gray-100 dark:border-gray-800 max-h-[64vh] overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-gray-50 dark:bg-gray-800 text-gray-500">
                <tr>
                  <th className="text-left px-3 py-1.5 font-semibold">Order</th>
                  <th className="text-left px-3 py-1.5 font-semibold">Ship To</th>
                  <th className="text-left px-3 py-1.5 font-semibold">Service</th>
                  <th className="text-left px-3 py-1.5 font-semibold">Tracking</th>
                  <th className="text-center px-3 py-1.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {pollData.items.map(item => {
                  const cfg = ITEM_STATUS_CONFIG[item.status] ?? ITEM_STATUS_CONFIG.PENDING
                  return (
                    <tr key={item.id} className={clsx(item.status === 'RUNNING' && 'bg-blue-50/50 dark:bg-blue-900/10')}>
                      <td className="px-3 py-1.5 font-medium text-gray-800 dark:text-gray-200 whitespace-nowrap">{item.order.olmNumber ? `OLM-${item.order.olmNumber}` : item.order.amazonOrderId}</td>
                      <td className="px-3 py-1.5 text-gray-600 dark:text-gray-300">
                        <div className="truncate max-w-[130px]" title={item.order.shipToName ?? ''}>{item.order.shipToName ?? '—'}</div>
                        {(item.order.shipToCity || item.order.shipToState) && <div className="text-[10px] text-gray-400">{[item.order.shipToCity, item.order.shipToState].filter(Boolean).join(', ')}</div>}
                      </td>
                      <td className="px-3 py-1.5 text-gray-600 dark:text-gray-300">
                        <div className="truncate max-w-[120px]" title={item.order.presetRateService ?? ''}>{item.order.presetRateService ?? '—'}</div>
                        {item.order.presetRateCarrier && <div className="text-[10px] text-gray-400">{item.order.presetRateCarrier}</div>}
                      </td>
                      <td className="px-3 py-1.5 font-mono text-[11px] text-gray-700 dark:text-gray-300">{item.order.trackingNumber ?? (item.status === 'FAILED' ? '—' : '…')}</td>
                      <td className="px-3 py-1.5 text-center">
                        <span className={clsx('inline-flex items-center gap-1 text-[10px] font-semibold', cfg.text)}>
                          {cfg.icon === 'spin' && <RefreshCcw size={9} className="animate-spin" />}
                          {cfg.icon === 'check' && <CheckCircle2 size={9} />}
                          {cfg.icon === 'x' && <XCircle size={9} />}
                          {cfg.label}
                        </span>
                        {item.status === 'FAILED' && item.error && <div className="text-[9px] text-red-500 leading-tight max-w-[140px] truncate" title={item.error}>{item.error}</div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

const TAB_LABELS: Record<ActiveTab, string> = {
  pending:   'Pending Orders',
  unshipped: 'Unshipped Orders',
  awaiting:  'Awaiting Verification',
  shipped:   'Shipped Orders',
  batches:   'Shipping Batches',
  cancelled: 'Cancelled Orders',
}

const EMPTY_MESSAGES: Record<ActiveTab, { title: string; sub: string }> = {
  pending:   { title: 'No pending orders.',               sub: 'Click Sync Orders to pull the latest from Amazon.' },
  unshipped: { title: 'No unshipped orders.',             sub: 'Process pending orders to reserve inventory and move them here.' },
  awaiting:  { title: 'No orders awaiting verification.', sub: 'Orders move here after a shipping label is purchased.' },
  shipped:   { title: 'No shipped orders found.',         sub: 'Orders move here after serialization and verification.' },
  batches:   { title: 'No shipping batches.',             sub: 'Label batches you run will appear here with live progress.' },
  cancelled: { title: 'No cancelled orders.',             sub: 'Cancelled orders will appear here.' },
}

// ─── Tracking status types & badge ───────────────────────────────────────────

interface TrackingInfo { status: string; deliveredAt: string | null; estimatedDelivery: string | null }
type TrackingResult = TrackingInfo | { error: string }

function trackingStatusBadge(info: TrackingResult | undefined, loading: boolean) {
  if (loading) {
    return <Loader2 size={12} className="animate-spin text-gray-400" />
  }
  if (!info) return null

  if ('error' in info) {
    return (
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-700 border border-amber-200 cursor-help"
        title={info.error}
      >
        Error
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
  if (s.includes('in transit') || s.includes('on the way') || s.includes('picked up') || s.includes('label created')) {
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
    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-100 text-amber-700 border border-amber-200">
      {info.status}
    </span>
  )
}

// ─── UploadLabelsModal ────────────────────────────────────────────────────────
// Upload manually-purchased shipping labels (e.g. Amazon "Buy Shipping") for an
// unshipped Amazon MFN order. Each uploaded file (PDF/PNG/JPEG) = 1 label; the
// server reformats it to 4×6. When uploads reach the order's total qty, the order
// auto-advances to Awaiting Verification, where the warehouse prints them. Also
// hosts the Nori "Retrieve from Amazon" trigger (Nori action 'retrieve_labels'),
// showing the request's pending / done / error state like the Nori panel.

interface UploadedLabelRow {
  id: string; sequence: number; trackingNumber: string | null; carrier: string | null
  fileName: string | null; source: string | null; requestId: string | null
  cost: number | null; createdAt: string
}
interface RetrieveRequestRow { id: string; status: string; result: string | null; createdAt: string; updatedAt: string }
interface LabelSlotState {
  totalQty: number; uploaded: number; finalized: boolean; workflowStatus: string
  request: RetrieveRequestRow | null; labels: UploadedLabelRow[]
}

const RETRIEVE_POLL_MS = 3_000
const RETRIEVE_STALE_MS = 15 * 60_000 // matches the server-side dedupe window

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(new Error('Could not read file'))
    r.readAsDataURL(file)
  })
}

function UploadLabelsModal({ order, onClose, onFinalized, onUploadedChange }: {
  order: Order; onClose: () => void; onFinalized: () => void; onUploadedChange?: (uploaded: number) => void
}) {
  const [st, setSt] = useState<LabelSlotState | null>(null)
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const wasFinalizedRef = useRef<boolean | null>(null)

  const totalQty = st?.totalQty ?? order.items.reduce((s, i) => s + i.quantityOrdered, 0)
  const uploaded = st?.uploaded ?? 0

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/orders/${order.id}/retrieve-labels`, { cache: 'no-store' })
      if (r.ok) setSt(await r.json())
    } catch { /* ignore */ }
  }, [order.id])

  useEffect(() => { void load() }, [load])

  // Keep the row's "Labels X/N" count in sync.
  useEffect(() => { if (st) onUploadedChange?.(st.uploaded) }, [st?.uploaded]) // eslint-disable-line react-hooks/exhaustive-deps

  // Order finalized while the modal is open → toast + close/refresh.
  useEffect(() => {
    if (!st) return
    if (wasFinalizedRef.current === false && st.finalized) {
      toast.success('All labels in — order moved to Awaiting Verification')
      onFinalized()
    }
    wasFinalizedRef.current = st.finalized
  }, [st, onFinalized])

  const req = st?.request ?? null
  const reqAge = req ? Date.now() - new Date(req.createdAt).getTime() : 0
  const reqStale = req?.status === 'pending' && reqAge > RETRIEVE_STALE_MS
  const retrieving = (req?.status === 'pending' && !reqStale && !st?.finalized) || starting

  // Poll while a retrieve request is pending; stops on done/error/finalized/stale.
  useEffect(() => {
    if (!retrieving || starting) return
    const id = window.setTimeout(() => { void load() }, RETRIEVE_POLL_MS)
    return () => window.clearTimeout(id)
  }, [retrieving, starting, st, load])

  async function uploadOne(file: File) {
    const labelData = await fileToBase64(file)
    const r = await fetch(`/api/orders/${order.id}/upload-label`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ labelData, fileName: file.name }),
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(`${file.name}: ${d.error ?? 'Upload failed'}`)
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setBusy(true); setErr(null)
    try {
      for (const file of Array.from(files)) {
        if (!/\.(pdf|png|jpe?g)$/i.test(file.name) && !/^(application\/pdf|image\/(png|jpeg))$/.test(file.type)) {
          throw new Error(`${file.name} is not a PDF, PNG or JPEG`)
        }
        await uploadOne(file)
        await load()
      }
    } catch (e) { setErr(e instanceof Error ? e.message : 'Upload failed') }
    finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
      await load()
    }
  }

  // Nori trigger: Nori reprints every Buy Shipping label in Seller Central and
  // uploads them to /api/nori/labels; we poll the request + upload progress.
  async function triggerRetrieve() {
    setStarting(true); setErr(null)
    try {
      const r = await fetch(`/api/orders/${order.id}/retrieve-labels`, { method: 'POST' })
      const d: { ok?: boolean; error?: string; deduped?: boolean; request?: RetrieveRequestRow } = await r.json().catch(() => ({}))
      if (d.request) setSt(prev => prev ? { ...prev, request: d.request! } : prev)
      if (!r.ok || !d.ok) throw new Error(d.error ?? 'Could not start retrieval')
      if (d.deduped) toast.info('A retrieval for this order is already in progress')
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not start retrieval')
    } finally {
      setStarting(false)
      await load()
    }
  }

  async function removeUpload(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/orders/${order.id}/upload-label?uploadId=${encodeURIComponent(id)}`, { method: 'DELETE' })
      await load()
    } catch { /* ignore */ } finally { setBusy(false) }
  }

  async function saveCost(uploadId: string, raw: string) {
    const cost = raw.trim() === '' ? null : Number(raw)
    if (cost != null && isNaN(cost)) return
    try {
      await fetch(`/api/orders/${order.id}/upload-label/${encodeURIComponent(uploadId)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cost }),
      })
      await load()
    } catch { /* ignore */ }
  }

  const complete = (uploaded >= totalQty && totalQty > 0) || !!st?.finalized
  const statusText = `${uploaded} of ${totalQty} label${totalQty === 1 ? '' : 's'} uploaded`
  const labelUrl = (id: string, download = false) =>
    `/api/orders/${order.id}/upload-label/${encodeURIComponent(id)}${download ? '?download=1' : ''}`
  const totalCost = st ? st.labels.reduce((s, u) => s + (u.cost ?? 0), 0) : 0
  const hasAnyCost = !!st && st.labels.some(u => u.cost != null)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg flex flex-col max-h-[90vh]" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <div>
            <h3 className="font-semibold text-gray-900 text-sm flex items-center gap-2"><Upload size={15} className="text-indigo-600" /> Shipping Labels</h3>
            <p className="text-xs text-gray-500 font-mono mt-0.5">{order.amazonOrderId}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={15} /></button>
        </div>

        <div className="px-5 py-4 space-y-4 overflow-y-auto">
          {/* Progress */}
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="flex items-center justify-between text-xs mb-1.5">
              <span className="font-medium text-gray-600">{statusText}</span>
              {complete && <span className="inline-flex items-center gap-1 text-green-700 font-semibold"><CheckCircle2 size={12} /> Complete</span>}
            </div>
            <div className="h-2 rounded-full bg-gray-200 overflow-hidden">
              <div className={clsx('h-full rounded-full transition-all', complete ? 'bg-emerald-500' : 'bg-indigo-500')}
                style={{ width: `${totalQty > 0 ? Math.min(100, (uploaded / totalQty) * 100) : 0}%` }} />
            </div>
            <p className="text-[11px] text-gray-400 mt-1.5">Each file (PDF/PNG/JPEG) is one label and is auto-reformatted to 4×6. When all {totalQty} are in, the order moves to Awaiting Verification to print.</p>
          </div>

          {err && <div className="flex items-start gap-2 p-2.5 rounded bg-red-50 border border-red-200 text-red-700 text-xs"><AlertCircle size={12} className="shrink-0 mt-0.5" />{err}</div>}

          {/* Latest Nori retrieve_labels request */}
          {req && (
            <div className={clsx('rounded-lg border p-2.5 text-xs',
              retrieving ? 'border-amber-200 bg-amber-50 text-amber-800'
                : req.status === 'done' ? 'border-green-200 bg-green-50 text-green-800'
                : req.status === 'error' ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-gray-200 bg-gray-50 text-gray-600')}>
              <div className="flex items-center gap-1.5 font-medium">
                {retrieving ? <Loader2 size={12} className="animate-spin" />
                  : req.status === 'done' ? <CheckCircle2 size={12} />
                  : req.status === 'error' ? <AlertCircle size={12} /> : <Clock size={12} />}
                {retrieving ? `Nori is retrieving labels… (${statusText})`
                  : req.status === 'done' ? 'Nori finished'
                  : req.status === 'error' ? 'Nori reported an error'
                  : 'No response from Nori after 15 min'}
                <span className="ml-auto font-normal opacity-70">{new Date(req.createdAt).toLocaleString()}</span>
              </div>
              {req.result && <p data-no-translate className="mt-1 whitespace-pre-wrap break-words">{req.result}</p>}
            </div>
          )}

          {!complete && (
            <>
              {/* Nori retrieve trigger */}
              <button onClick={triggerRetrieve} disabled={retrieving || busy}
                className="w-full h-10 rounded-lg bg-indigo-600 text-white text-xs font-semibold flex items-center justify-center gap-2 hover:bg-indigo-700 disabled:opacity-60">
                {retrieving
                  ? <><RefreshCcw size={13} className="animate-spin" /> Retrieving… ({statusText})</>
                  : <><Download size={13} /> {req ? 'Retrieve from Amazon again' : 'Retrieve from Amazon'}</>}
              </button>

              {/* Manual upload */}
              <div>
                <input ref={fileRef} type="file" accept="application/pdf,image/png,image/jpeg" multiple hidden
                  onChange={e => handleFiles(e.target.files)} />
                <button onClick={() => fileRef.current?.click()} disabled={busy}
                  className="w-full h-10 rounded-lg border-2 border-dashed border-gray-300 text-gray-600 text-xs font-medium flex items-center justify-center gap-2 hover:border-indigo-400 hover:text-indigo-600 disabled:opacity-60">
                  {busy ? <><RefreshCcw size={13} className="animate-spin" /> Uploading…</> : <><Upload size={13} /> Upload label file(s) manually</>}
                </button>
              </div>
            </>
          )}

          {/* Attached labels */}
          {st && st.labels.length > 0 && (
            <div className="space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">Attached labels</p>
              {st.labels.map(u => (
                <div key={u.id} className="flex items-start gap-2 px-2.5 py-1.5 rounded border border-gray-100 bg-white text-xs">
                  <FileText size={13} className="text-indigo-500 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-gray-700">Label {u.sequence}</span>
                      <span className={clsx('px-1 rounded text-[9px] font-semibold uppercase',
                        u.source === 'nori' ? 'bg-indigo-50 text-indigo-600' : 'bg-gray-100 text-gray-500')}>
                        {u.source === 'nori' ? 'Nori' : 'Manual'}
                      </span>
                      {u.carrier && <span className="text-gray-500">{u.carrier}</span>}
                    </div>
                    {u.trackingNumber && <div className="font-mono text-gray-500 truncate">{u.trackingNumber}</div>}
                    <div className="text-[10px] text-gray-400 truncate">
                      {u.fileName ? <span data-no-translate>{u.fileName} · </span> : null}{new Date(u.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {/* Per-label shipping cost */}
                  <div className="flex items-center gap-0.5 shrink-0 mt-0.5" title="Shipping cost for this label">
                    <span className="text-gray-400 text-[11px]">$</span>
                    <input
                      type="number" step="0.01" min="0" placeholder="0.00"
                      defaultValue={u.cost ?? ''} key={`${u.id}-${u.cost ?? ''}`}
                      onBlur={e => { const v = e.target.value.trim() === '' ? null : Number(e.target.value); if (v !== u.cost) saveCost(u.id, e.target.value) }}
                      className="w-14 h-6 rounded border border-gray-300 px-1 text-right text-[11px] focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    />
                  </div>
                  <a href={labelUrl(u.id)} target="_blank" rel="noopener noreferrer" title="View 4×6 label"
                    className="text-gray-400 hover:text-indigo-600 mt-0.5"><Eye size={12} /></a>
                  <a href={labelUrl(u.id, true)} title="Download 4×6 label"
                    className="text-gray-400 hover:text-indigo-600 mt-0.5"><Download size={12} /></a>
                  {!complete && (
                    <button onClick={() => removeUpload(u.id)} disabled={busy} title="Remove"
                      className="text-gray-300 hover:text-red-500 disabled:opacity-40 mt-0.5"><Trash2 size={12} /></button>
                  )}
                </div>
              ))}
              {hasAnyCost && (
                <div className="flex justify-between px-2.5 pt-1 text-xs font-semibold text-gray-700">
                  <span>Total label cost</span>
                  <span className="tabular-nums">${totalCost.toFixed(2)}</span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t shrink-0 flex justify-end">
          <button onClick={onClose} className="px-3 py-1.5 text-xs text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50">
            {complete ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function UnshippedOrders() {
  const [accounts, setAccounts]                   = useState<AmazonAccountDTO[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [accountsError, setAccountsError]         = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<ActiveTab>('pending')
  useEffect(() => {
    try {
      const stored = localStorage.getItem(TAB_KEY) as ActiveTab | null
      if (stored) setActiveTab(stored)
    } catch { /* */ }
  }, [])

  const [orders, setOrders]               = useState<Order[]>([])
  const [pagination, setPagination]       = useState<Pagination>({ page: 1, pageSize: 50, total: 0, totalPages: 0 })
  const [loading, setLoading]             = useState(false)
  const [fetchError, setFetchError]       = useState<string | null>(null)

  const [search, setSearch]               = useState('')
  const [page, setPage]                   = useState(1)
  const [pageSize, setPageSize]           = useState(500)
  const [fetchKey, setFetchKey]           = useState(0)
  const [sortBy, setSortBy]               = useState('purchaseDate')
  const [sortDir, setSortDir]             = useState<'asc' | 'desc'>('desc')

  const [syncing, setSyncing]             = useState(false)
  const [syncSource, setSyncSource]       = useState<'all' | 'amazon' | 'backmarket'>('all')
  const [noriOpen, setNoriOpen]           = useState(false) // compact "Nori" toolbar menu
  const [toolsOpen, setToolsOpen]         = useState(false) // desktop "Tools" overflow for sync / ShipStation actions
  const [refreshingSS, setRefreshingSS]   = useState(false) // "Refresh ShipStation" (store refresh) button
  // Auto-refresh the ShipStation store pull on an interval (opt-in, persisted).
  const [autoRefreshSS, setAutoRefreshSS] = useState(false)
  const [autoRefreshMin, setAutoRefreshMin] = useState(15)
  // Auto Process (scheduled auto-labeling). While its master switch is ON the
  // regular browser ShipStation auto-refresh below is paused — the cycle
  // refreshes ShipStation itself. The saved ssAutoRefresh / ssAutoRefreshMin
  // preference is never touched, so it resumes as soon as Auto Process is off.
  const { user: authUser } = useAuth()
  const isAdmin = authUser?.role === 'ADMIN'
  const { enabled: autoProcessOn, activity: autoProcessActivity, refresh: refreshAutoProcessStatus, setEnabled: setAutoProcessOn } = useAutoProcessStatus()
  const [showAutoProcessModal, setShowAutoProcessModal] = useState(false)
  const [runningAutoNow, setRunningAutoNow] = useState(false)

  // "Auto Process Now" — trigger a cycle immediately instead of waiting for the
  // countdown. The cycle runs in the background; refresh the monitor so its
  // countdown flips to the live working state (and resets to the next cycle after).
  async function handleRunAutoProcessNow() {
    if (runningAutoNow || autoProcessActivity?.active) return
    setRunningAutoNow(true)
    const toastId = toast.loading('Starting an Auto Process run…')
    try {
      const res = await fetch('/api/auto-process/run-now', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error ?? 'Failed to start Auto Process')
      toast.success('Auto Process run started', { id: toastId })
      refreshAutoProcessStatus()
      setTimeout(refreshAutoProcessStatus, 2_000)
      setTimeout(refreshAutoProcessStatus, 6_000)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to start Auto Process', { id: toastId })
    } finally {
      setRunningAutoNow(false)
    }
  }
  // Stable (the settings modal's loader depends on it).
  const onAutoProcessEnabledChange = useCallback((on: boolean) => { setAutoProcessOn(on); refreshAutoProcessStatus() }, [setAutoProcessOn, refreshAutoProcessStatus])
  const [lastSSRefresh, setLastSSRefresh] = useState<number | null>(null)
  const [syncStatus, setSyncStatus]       = useState<SyncJob | null>(null)
  const [bmSyncStatus, setBmSyncStatus]   = useState<SyncJob | null>(null)
  const [syncError, setSyncError]         = useState<string | null>(null)
  const [ssEnriching, setSsEnriching]     = useState(false)
  const [ssEnrichResult, setSsEnrichResult] = useState<{ enriched: number; addresses: number } | null>(null)
  const [ssProgress, setSsProgress]       = useState('')
  const [showSyncBar, setShowSyncBar]     = useState(false)
  const [lastSyncInfo, setLastSyncInfo]   = useState<Record<string, { completedAt: string; trigger: string; totalSynced: number } | null>>({})

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const bmPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const syncBarTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Buyer cancellation check state
  type CancelFlaggedOrder = { id: string; amazonOrderId: string; olmNumber: number | null; buyerCancelReason: string | null; workflowStatus: string }
  const [checkingCancels, setCheckingCancels]   = useState(false)
  const [cancelFlagged, setCancelFlagged]       = useState<CancelFlaggedOrder[] | null>(null)
  const [cancelCheckedCount, setCancelCheckedCount] = useState<number | null>(null)
  const [cancelCheckError, setCancelCheckError] = useState<string | null>(null)
  const [cancelProgress, setCancelProgress]     = useState<string | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [cancelDebug, setCancelDebug]           = useState<any>(null)

  const [ssAccount, setSSAccount]         = useState<SSAccount | null>(null)
  const [showConnectSS, setShowConnectSS] = useState(false)
  const [labelOrder, setLabelOrder]       = useState<Order | null>(null)
  const [processOrder, setProcessOrder]   = useState<Order | null>(null)
  const [verifyOrder, setVerifyOrder]     = useState<Order | null>(null)
  const [uploadLabelsOrder, setUploadLabelsOrder] = useState<Order | null>(null)
  // Amazon order ids with an in-flight Nori label retrieval — spins the row's
  // Labels button. Polled while on the Unshipped tab.
  const [retrievingLabelIds, setRetrievingLabelIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (activeTab !== 'unshipped') { setRetrievingLabelIds(new Set()); return }
    let stop = false
    const tick = () => fetch('/api/orders/label-retrievals/pending')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!stop && Array.isArray(d?.pending)) setRetrievingLabelIds(new Set<string>(d.pending)) })
      .catch(() => {})
    tick()
    const id = window.setInterval(tick, 8_000)
    return () => { stop = true; clearInterval(id) }
  }, [activeTab, fetchKey])

  // Unprocess / cancel / reinstate state
  const [unprocessingId, setUnprocessingId]       = useState<string | null>(null)
  const [cancellingId, setCancellingId]           = useState<string | null>(null)
  const [bulkCancelling, setBulkCancelling]       = useState(false)
  const [bulkCancelResult, setBulkCancelResult]   = useState<{ cancelled: number; total: number; errors: string[] } | null>(null)
  const [requestingWeightDims, setRequestingWeightDims] = useState(false)
  const [savingWeightDimsId, setSavingWeightDimsId]     = useState<string | null>(null)
  const [requestingSerialize, setRequestingSerialize]   = useState(false)
  const [reinstatingId, setReinstatingId]         = useState<string | null>(null)
  const [voidingId, setVoidingId]                 = useState<string | null>(null)
  const [voidSuccessMsg, setVoidSuccessMsg]       = useState<string | null>(null)

  // Wholesale state
  const [wholesaleOrders, setWholesaleOrders]             = useState<Order[]>([])
  const [wholesaleShipOrder, setWholesaleShipOrder]       = useState<Order | null>(null)
  const [wholesaleSerializeOrder, setWholesaleSerializeOrder] = useState<Order | null>(null)
  const [manualShipOrder, setManualShipOrder]             = useState<Order | null>(null)
  const [wholesaleProcessOrder, setWholesaleProcessOrder] = useState<Order | null>(null)
  const [printingLabelId, setPrintingLabelId] = useState<string | null>(null)

  // Open the most recent generated shipping label PDF for a wholesale order.
  async function printWholesaleLabel(orderId: string) {
    if (!(await confirmReprint(orderId))) return
    setPrintingLabelId(orderId)
    const toastId = toast.loading('Fetching shipping label…')
    try {
      // Server merges all pieces of the latest shipment into one PDF, so every
      // box prints from a single tab (no per-tab pop-up blocking).
      const res = await fetch(`/api/wholesale/orders/${orderId}/shipping-label/print`)
      const data = await res.json()
      if (!res.ok || !data.labelData) { toast.error(data.error ?? 'Could not load labels', { id: toastId }); return }
      const bytes = Uint8Array.from(atob(data.labelData), c => c.charCodeAt(0))
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const win = window.open(url, '_blank')
      if (!win) { toast.error('Pop-up blocked — allow pop-ups and try again', { id: toastId }) }
      else { toast.success(`Opened ${data.count} label${data.count !== 1 ? 's' : ''}`, { id: toastId }); setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    } catch {
      toast.error('Failed to open label', { id: toastId })
    } finally {
      setPrintingLabelId(null)
    }
  }

  // Order detail modal
  const [detailOrder, setDetailOrder] = useState<Order | null>(null)
  const [unserializeOrder, setUnserializeOrder] = useState<Order | null>(null)

  // Tracking status state (shipped tab)
  const [trackingMap, setTrackingMap]         = useState<Record<string, TrackingResult>>({})
  const [trackingLoading, setTrackingLoading] = useState<Set<string>>(new Set())

  // Fetch live tracking status when shipped tab is active
  useEffect(() => {
    if (activeTab !== 'shipped' || orders.length === 0) return

    const trackable = orders
      .map((o) => o.label?.trackingNumber ?? o.shipTracking)
      .filter((tn): tn is string => {
        if (!tn) return false
        const c = detectCarrier(tn)
        return c === 'UPS' || c === 'FEDEX'
      })

    const unique = Array.from(new Set(trackable)).filter((tn) => !trackingMap[tn])
    if (unique.length === 0) return

    const batches: string[][] = []
    for (let i = 0; i < unique.length; i += 20) {
      batches.push(unique.slice(i, i + 20))
    }

    setTrackingLoading((prev) => {
      const next = new Set(prev)
      unique.forEach((tn) => next.add(tn))
      return next
    })

    let cancelled = false
    ;(async () => {
      for (const batch of batches) {
        if (cancelled) break
        try {
          const res = await fetch('/api/ups/batch-track', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trackingNumbers: batch }),
          })
          if (!res.ok) continue
          const data: { results: Record<string, TrackingResult> } = await res.json()
          if (!cancelled) setTrackingMap((prev) => ({ ...prev, ...data.results }))
        } catch { /* ignore */ }
        if (!cancelled) {
          setTrackingLoading((prev) => {
            const next = new Set(prev)
            batch.forEach((tn) => next.delete(tn))
            return next
          })
        }
      }
    })()

    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, orders])

  // Shipping presets state
  const [presets, setPresets]                 = useState<ShippingPreset[]>([])
  // Package presets state
  const [packagePresets, setPackagePresets]           = useState<PackagePreset[]>([])
  const [selectedPackagePresetId, setSelectedPackagePresetId] = useState('')
  const [applyingPackagePreset, setApplyingPackagePreset]     = useState(false)
  const [pkgRatingOrderIds, setPkgRatingOrderIds]             = useState<Set<string>>(new Set())
  const [applyPkgResult, setApplyPkgResult]                   = useState<{ applied: number; total: number; errors: { orderId: string; amazonOrderId: string; error: string }[] } | null>(null)
  const [showPackagePresetModal, setShowPackagePresetModal]   = useState(false)
  // Default package presets state (apply defaults from product mapping)
  const [applyingDefaultPresets, setApplyingDefaultPresets]   = useState(false)
  const [defaultPresetApplyingIds, setDefaultPresetApplyingIds] = useState<Set<string>>(new Set())
  const [applyDefaultResult, setApplyDefaultResult]           = useState<{ applied: number; total: number; skipped: number; errors: { orderId: string; amazonOrderId: string; error: string }[] } | null>(null)
  const [filterChannel, setFilterChannel]                       = useState<'all' | 'amazon' | 'backmarket' | 'ebay' | 'wholesale' | 'accessorial'>('all')
  const [filterPkgPreset, setFilterPkgPreset]                 = useState<'all' | 'assigned' | 'unassigned'>('all')
  const [filterPrime, setFilterPrime]                           = useState(false)
  const [filterDueToday, setFilterDueToday]                     = useState(false)
  // Show only multi-quantity orders — more than one unit across all line items.
  const [filterMultiQty, setFilterMultiQty]                     = useState(false)
  // Show only orders currently flagged SKIPPED by Auto Process (server-side filter).
  const [filterAutoSkipped, setFilterAutoSkipped]               = useState(false)
  // Rate shop using applied presets
  const [rateShoppingApplied, setRateShoppingApplied]         = useState(false)
  const [applyingBmRules, setApplyingBmRules]                 = useState(false)
  const [rateShopAppliedIds, setRateShopAppliedIds]           = useState<Set<string>>(new Set())
  const [rateShopAppliedResult, setRateShopAppliedResult]     = useState<{ applied: number; total: number; skipped: number; errors: { orderId: string; amazonOrderId: string; error: string }[] } | null>(null)
  const [selectedPresetId, setSelectedPresetId] = useState('')
  const [presetShipDate, setPresetShipDate]     = useState(() => new Date().toISOString().slice(0, 10))
  // A tab left open overnight keeps yesterday's ship date — roll it to today when
  // the tab/window regains focus so rate-shops never use a stale (past) date.
  useEffect(() => {
    const refresh = () => {
      const today = new Date().toLocaleDateString('en-CA')
      setPresetShipDate(d => (d < today ? today : d))
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  const [fedexDirectOnly, setFedexDirectOnly]  = useState(false)
  // Amazon Buy Shipping carrier restriction for bulk rate shopping — for days
  // when only one carrier picks up from the warehouse.
  const [bulkCarrier, setBulkCarrier] = useState<'all' | 'ups' | 'fedex'>('all')
  const [selectedOrderIds, setSelectedOrderIds] = useState<Set<string>>(new Set())
  const [applyingPreset, setApplyingPreset]       = useState(false)
  const [ratingOrderIds, setRatingOrderIds]       = useState<Set<string>>(new Set())
  const [applyPresetResult, setApplyPresetResult] = useState<{ applied: number; total: number; errors: { orderId: string; amazonOrderId: string; error: string }[] } | null>(null)
  const [showPresetModal, setShowPresetModal]     = useState(false)
  const [showPickList, setShowPickList]           = useState(false)

  // Tab counts
  const [tabCounts, setTabCounts] = useState<{ pending: number; unshipped: number; awaiting: number; dueOutToday: number; shippedToday: number } | null>(null)

  // Label batch state
  const [activeBatchId,    setActiveBatchId]    = useState<string | null>(null)
  const [showBatchConfirm, setShowBatchConfirm] = useState(false)
  const [showBatchHistory, setShowBatchHistory] = useState(false)
  // Live count of actively-processing label batches, for the tab badge.
  const [activeBatchCount, setActiveBatchCount] = useState(0)


  // BackMarket confirm order state
  const [confirmingBmId, setConfirmingBmId] = useState<string | null>(null)

  const [bmShippingId, setBmShippingId]         = useState<string | null>(null)
  const [bmShipError, setBmShipError]           = useState<string | null>(null)
  const [bmManualShipOrder, setBmManualShipOrder] = useState<Order | null>(null)

  // Ship-by-item scan state
  const [scanInput, setScanInput]               = useState('')
  const [scanLoading, setScanLoading]           = useState(false)
  const [scanError, setScanError]               = useState<string | null>(null)
  const [shipByItemData, setShipByItemData]     = useState<{ order: Order; serialNumber: string; serialSku: string } | null>(null)

  // Bulk process state
  const [bulkProcessing,      setBulkProcessing]      = useState(false)
  const [bulkOrderInventories, setBulkOrderInventories] = useState<BulkOrderInventory[] | null>(null)


  useEffect(() => { try { localStorage.setItem(TAB_KEY, activeTab) } catch { /* */ } }, [activeTab])

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    fetch('/api/shipstation/accounts', { signal: controller.signal })
      .then(r => r.ok ? r.json() : Promise.reject())
      .then((data: SSAccount[]) => { if (Array.isArray(data)) setSSAccount(data[0] ?? null) })
      .catch(() => {})
      .finally(() => clearTimeout(timeout))
  }, [])

  useEffect(() => {
    fetch('/api/accounts')
      .then(async r => { if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error ?? `${r.status}`) } return r.json() })
      .then((data: AmazonAccountDTO[]) => {
        if (!Array.isArray(data) || data.length === 0) { setAccountsError('No Amazon accounts connected. Go to Connect Amazon to add one.'); return }
        setAccounts(data); setSelectedAccountId(data[0].id)
      })
      .catch(err => setAccountsError(err.message))
  }, [])

  function fetchPresets() {
    fetch('/api/shipping-presets')
      .then(r => r.ok ? r.json() : [])
      .then((data: ShippingPreset[]) => {
        if (!Array.isArray(data)) return
        setPresets(data)
        // Pre-select default preset if nothing selected yet
        const def = data.find(p => p.isDefault)
        if (def) setSelectedPresetId(prev => prev || def.id)
      })
      .catch(() => {})
  }

  useEffect(() => { fetchPresets() }, [])

  function fetchPackagePresets() {
    fetch('/api/package-presets')
      .then(r => r.ok ? r.json() : [])
      .then((data: PackagePreset[]) => {
        if (!Array.isArray(data)) return
        setPackagePresets(data)
        const def = data.find(p => p.isDefault)
        if (def) setSelectedPackagePresetId(prev => prev || def.id)
      })
      .catch(() => {})
  }

  useEffect(() => { fetchPackagePresets() }, [])

  // Fetch last sync timestamps per marketplace
  const fetchLastSync = useCallback(() => {
    fetch('/api/orders/sync?lastSync=true')
      .then(r => r.ok ? r.json() : {})
      .then(d => setLastSyncInfo(d))
      .catch(() => {})
  }, [])
  useEffect(() => { fetchLastSync() }, [fetchLastSync])

  useEffect(() => {
    if (!selectedAccountId) return
    // The "Shipping Batches" tab is not an orders view — it renders its own
    // live batch-progress panel, so skip the marketplace orders fetch.
    if (activeTab === 'batches') {
      setOrders([]); setPagination({ page: 1, pageSize: 50, total: 0, totalPages: 0 }); setLoading(false); setFetchError(null)
      return
    }
    // When filtering to wholesale only, skip the marketplace orders fetch entirely
    if (filterChannel === 'wholesale') {
      setOrders([]); setPagination({ page: 1, pageSize: 50, total: 0, totalPages: 0 }); setLoading(false); setFetchError(null)
      return
    }
    let cancelled = false
    setLoading(true); setFetchError(null)
    // 'sku' sort is handled client-side; pass 'purchaseDate' as server sort in that case
    const serverSortBy = sortBy === 'sku' ? 'purchaseDate' : sortBy
    const params = new URLSearchParams({ accountId: selectedAccountId, tab: activeTab, page: String(page), pageSize: String(pageSize), sortBy: serverSortBy, sortDir })
    if (search) params.set('search', search)
    if (filterChannel === 'amazon' || filterChannel === 'backmarket' || filterChannel === 'ebay') params.set('orderSource', filterChannel)
    if (filterChannel === 'accessorial') params.set('accessorial', '1')
    // "Ship By Today" only applies to tabs that carry a ship-by deadline
    if (filterDueToday && (activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting')) params.set('dueToday', '1')
    // "Auto Process Skipped" shares the same tabs as "Ship By Today"
    if (filterAutoSkipped && (activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting')) params.set('autoProcessSkipped', '1')
    fetch(`/api/orders?${params}`)
      .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? `${res.status}`) } return res.json() })
      .then(({ data, pagination: p }) => {
        if (!cancelled) {
          setOrders(data); setPagination(p)
        }
      })
      .catch(err => { if (!cancelled) setFetchError(err instanceof Error ? err.message : String(err)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [selectedAccountId, activeTab, page, pageSize, search, sortBy, sortDir, fetchKey, filterChannel, filterDueToday, filterAutoSkipped])

  useEffect(() => { setPage(1); setFetchKey(k => k + 1); setSelectedOrderIds(new Set()) }, [search, selectedAccountId, pageSize, activeTab, sortBy, sortDir, filterChannel, filterDueToday, filterAutoSkipped])

  // Fetch tab counts whenever the account, fetchKey, or channel filter changes
  useEffect(() => {
    if (!selectedAccountId) return
    const params = new URLSearchParams({ accountId: selectedAccountId })
    if (filterChannel === 'amazon' || filterChannel === 'backmarket' || filterChannel === 'ebay' || filterChannel === 'wholesale') params.set('orderSource', filterChannel)
    if (filterChannel === 'accessorial') params.set('accessorial', '1')
    fetch(`/api/orders/counts?${params}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d) setTabCounts(d) })
      .catch(() => {})
  }, [selectedAccountId, fetchKey, filterChannel])

  // Poll the active (PENDING/RUNNING) label-batch count for the tab badge.
  // Fast while viewing the Batches tab, slower otherwise, so an in-flight batch
  // is visible at a glance from any tab.
  useEffect(() => {
    let stopped = false
    const tick = () => {
      fetch('/api/orders/label-batch/active-count')
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (!stopped && d && typeof d.active === 'number') setActiveBatchCount(d.active) })
        .catch(() => {})
    }
    tick()
    const interval = setInterval(tick, activeTab === 'batches' ? 4000 : 20000)
    return () => { stopped = true; clearInterval(interval) }
  }, [activeTab, fetchKey])

  // Wholesale orders fetch — runs in parallel with the marketplace orders fetch
  useEffect(() => {
    // When filtering to a marketplace-only channel (or accessorial), skip wholesale fetch entirely
    if (filterChannel === 'amazon' || filterChannel === 'backmarket' || filterChannel === 'accessorial') {
      setWholesaleOrders([]); return
    }
    // Wholesale orders are never auto-processed, so none can be flagged SKIPPED
    if (filterAutoSkipped && (activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting')) {
      setWholesaleOrders([]); return
    }

    // Map active tab → wholesale fulfillmentStatus (wholesale skips the 'awaiting' step)
    const statusMap: Partial<Record<ActiveTab, string>> = {
      pending:   'PENDING',
      unshipped: 'PROCESSING',
      shipped:   'SHIPPED',
      cancelled: 'CANCELLED',
    }
    const fulfillmentStatus = statusMap[activeTab]
    if (!fulfillmentStatus) { setWholesaleOrders([]); return }

    let cancelled = false
    const params = new URLSearchParams({ fulfillmentStatus })
    if (search) params.set('search', search)

    fetch(`/api/wholesale/orders/for-grid?${params}`)
      .then(r => r.ok ? r.json() : { data: [] })
      .then(({ data }: { data: Order[] }) => {
        if (!cancelled) setWholesaleOrders(Array.isArray(data) ? data : [])
      })
      .catch(() => { if (!cancelled) setWholesaleOrders([]) })

    return () => { cancelled = true }
  }, [activeTab, search, fetchKey, filterChannel, filterAutoSkipped])

  function dismissSyncBarLater() {
    if (syncBarTimerRef.current) clearTimeout(syncBarTimerRef.current)
    syncBarTimerRef.current = setTimeout(() => setShowSyncBar(false), 5_000)
  }

  function startPollForJob(
    jobId: string,
    ref: typeof pollRef,
    setSt: typeof setSyncStatus,
    onDone: () => void,
    errorPrefix: string,
  ) {
    ref.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/orders/sync?jobId=${jobId}`)
        if (!res.ok) return
        const job: SyncJob = await res.json()
        setSt(job)
        // Refresh tab counts in real-time while syncing
        if (selectedAccountId && job.status === 'RUNNING') {
          fetch(`/api/orders/counts?accountId=${selectedAccountId}`)
            .then(r => r.ok ? r.json() : null)
            .then(d => { if (d) setTabCounts(d) })
            .catch(() => {})
        }
        if (job.status === 'COMPLETED' || job.status === 'FAILED') {
          clearInterval(ref.current!); ref.current = null
          if (job.status === 'FAILED') setSyncError(prev => prev ? `${prev}; ${errorPrefix}` : (job.errorMessage ?? errorPrefix))
          onDone()
        }
      } catch { /* transient */ }
    }, 5_000)
  }

  // Trigger a ShipStation store refresh (all stores) via the stored V1 credentials,
  // then report each store's refresh status and re-fetch the grid shortly after.
  async function refreshShipStation() {
    if (refreshingSS) return
    setRefreshingSS(true)
    const toastId = toast.loading('Refreshing ShipStation stores…')
    try {
      const res = await fetch('/api/shipstation/refresh', { method: 'POST' })
      const data: {
        ok?: boolean; error?: string; message?: string; inProgress?: boolean; statusError?: string | null
        stores?: { storeId: number; name: string; refreshStatus: string | null; refreshDate: string | null }[]
      } = await res.json().catch(() => ({}))
      if (!res.ok || !data.ok) throw new Error(data.error ?? `ShipStation refresh failed (HTTP ${res.status})`)
      const stores = data.stores ?? []
      const lines = stores.map(st =>
        `${st.name}: ${st.refreshStatus ?? 'unknown'}${st.refreshDate ? ` · ${new Date(st.refreshDate).toLocaleString()}` : ''}`)
      if (data.statusError) lines.push(`Could not read store statuses: ${data.statusError}`)
      toast.success(data.inProgress ? 'ShipStation refresh started (still in progress)' : 'ShipStation refresh requested', {
        id: toastId,
        description: lines.length
          ? <div data-no-translate className="whitespace-pre-line">{lines.join('\n')}</div>
          : data.message,
        duration: 10_000,
      })
      const now = Date.now()
      setLastSSRefresh(now)
      try { localStorage.setItem('ssLastRefresh', String(now)) } catch { /* */ }
      // Give ShipStation a moment to import, then reload the grid.
      setTimeout(() => setFetchKey(k => k + 1), 5_000)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ShipStation refresh failed', { id: toastId })
    } finally {
      setRefreshingSS(false)
    }
  }

  // Persisted auto-refresh preference — load once on mount (localStorage is
  // client-only, so read it in an effect, not during render). Preference is
  // written in the change handlers below, NOT in a persist effect — an effect
  // keyed on the state would fire on mount with the pre-load default and clobber
  // the saved value (which is why the toggle reset on every refresh).
  useEffect(() => {
    try {
      setAutoRefreshSS(localStorage.getItem('ssAutoRefresh') === '1')
      const min = Number(localStorage.getItem('ssAutoRefreshMin'))
      if (Number.isFinite(min) && min > 0) setAutoRefreshMin(min)
      const last = Number(localStorage.getItem('ssLastRefresh'))
      if (Number.isFinite(last) && last > 0) setLastSSRefresh(last)
    } catch { /* */ }
  }, [])

  // Keep the interval calling the LATEST refresh fn without resetting the timer
  // every render.
  const refreshSSRef = useRef(refreshShipStation)
  refreshSSRef.current = refreshShipStation
  // Paused (not cleared) while Auto Process is ON — the timer restarts from the
  // saved setting when the status poll sees it turned off (manually / midnight).
  useEffect(() => {
    if (!autoRefreshSS || !ssAccount || autoProcessOn) return
    const id = window.setInterval(() => { refreshSSRef.current() }, Math.max(1, autoRefreshMin) * 60_000)
    return () => clearInterval(id)
  }, [autoRefreshSS, autoRefreshMin, ssAccount, autoProcessOn])

  // Auto Process is shopping rates server-side right now — rates land per order in
  // the DB as the robot works. Poll the grid every 5s during this phase so each
  // order's rate "pops in" live (and its lightning pill flips from Shopping → rate).
  const autoShopping = (autoProcessActivity?.active && autoProcessActivity.phase === 'rate_shopping') ?? false

  // SILENT background refresh — merges only the live-changing rate / auto-process
  // fields into existing rows by id, preserving object identity for unchanged rows.
  // Crucially it never touches `loading` (which blanks the table to a spinner) or
  // the orders array identity wholesale, so the grid updates without blinking.
  const silentMergeOrders = useCallback(async () => {
    if (!selectedAccountId || activeTab === 'batches' || filterChannel === 'wholesale') return
    const serverSortBy = sortBy === 'sku' ? 'purchaseDate' : sortBy
    const params = new URLSearchParams({ accountId: selectedAccountId, tab: activeTab, page: String(page), pageSize: String(pageSize), sortBy: serverSortBy, sortDir })
    if (search) params.set('search', search)
    if (filterChannel === 'amazon' || filterChannel === 'backmarket' || filterChannel === 'ebay') params.set('orderSource', filterChannel)
    if (filterChannel === 'accessorial') params.set('accessorial', '1')
    if (filterDueToday && (activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting')) params.set('dueToday', '1')
    if (filterAutoSkipped && (activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting')) params.set('autoProcessSkipped', '1')
    try {
      const res = await fetch(`/api/orders?${params}`)
      if (!res.ok) return
      const { data } = await res.json() as { data: Order[] }
      const byId = new Map(data.map(o => [o.id, o]))
      setOrders(prev => prev.map(o => {
        const next = byId.get(o.id)
        if (!next) return o
        const unchanged =
          o.presetRateAmount === next.presetRateAmount &&
          o.presetRateCarrier === next.presetRateCarrier &&
          o.presetRateService === next.presetRateService &&
          o.presetRateId === next.presetRateId &&
          o.presetRateError === next.presetRateError &&
          o.autoProcessStatus === next.autoProcessStatus &&
          o.autoProcessedAt === next.autoProcessedAt &&
          o.autoProcessSkipReason === next.autoProcessSkipReason
        if (unchanged) return o // preserve identity → no re-render for this row
        return {
          ...o,
          presetRateAmount:   next.presetRateAmount,
          presetRateCarrier:  next.presetRateCarrier,
          presetRateService:  next.presetRateService,
          presetRateId:       next.presetRateId,
          presetRateError:    next.presetRateError,
          presetRateCheckedAt: next.presetRateCheckedAt,
          autoProcessStatus:  next.autoProcessStatus,
          autoProcessedAt:    next.autoProcessedAt,
          autoProcessSkipReason: next.autoProcessSkipReason,
        }
      }))
    } catch { /* silent — a dropped poll just retries next tick */ }
  }, [selectedAccountId, activeTab, page, pageSize, search, sortBy, sortDir, filterChannel, filterDueToday, filterAutoSkipped])
  const silentMergeRef = useRef(silentMergeOrders)
  silentMergeRef.current = silentMergeOrders

  useEffect(() => {
    if (!autoShopping) return
    const id = window.setInterval(() => { silentMergeRef.current() }, 5_000)
    return () => clearInterval(id)
  }, [autoShopping])

  async function startSync() {
    if (!selectedAccountId) return
    // Cancel any existing poll (including stale reconnects) before starting fresh
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
    if (bmPollRef.current) { clearInterval(bmPollRef.current); bmPollRef.current = null }
    if (syncBarTimerRef.current) { clearTimeout(syncBarTimerRef.current); syncBarTimerRef.current = null }
    setSyncing(true); setSyncStatus(null); setBmSyncStatus(null); setSyncError(null)
    setShowSyncBar(true); setSsEnrichResult(null)
    // Also kick off a ShipStation store refresh in parallel so new orders flow into
    // ShipStation too — fire-and-forget (it has its own toast/progress).
    if (ssAccount && !refreshingSS) refreshShipStation()
    try {
      const { jobId, bmJobId } = await apiPost<{ jobId?: string; bmJobId?: string }>('/api/orders/sync', { accountId: selectedAccountId, source: syncSource })

      // Track completion of both jobs
      let amazonDone = !jobId
      let bmDone = !bmJobId

      const checkAllDone = () => {
        if (amazonDone && bmDone) {
          setSyncing(false)
          setFetchKey(k => k + 1)
          fetchLastSync()
          // Auto-trigger ShipStation enrichment after sync completes
          if (selectedAccountId && (syncSource === 'amazon' || syncSource === 'all')) {
            checkShipStationSync().finally(() => dismissSyncBarLater())
          } else {
            dismissSyncBarLater()
          }
        }
      }

      if (jobId) startPollForJob(jobId, pollRef, setSyncStatus, () => { amazonDone = true; checkAllDone() }, 'Amazon sync failed')
      if (bmJobId) startPollForJob(bmJobId, bmPollRef, setBmSyncStatus, () => { bmDone = true; checkAllDone() }, 'BM sync failed')

      if (!jobId && !bmJobId) {
        setSyncing(false)
        setSyncError('No sync sources available')
        dismissSyncBarLater()
      }
    } catch (err) { setSyncError(err instanceof Error ? err.message : String(err)); setSyncing(false); dismissSyncBarLater() }
  }

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current)
    if (bmPollRef.current) clearInterval(bmPollRef.current)
    if (syncBarTimerRef.current) clearTimeout(syncBarTimerRef.current)
  }, [])

  async function resetSync() {
    if (!selectedAccountId) return
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
    if (bmPollRef.current) { clearInterval(bmPollRef.current); bmPollRef.current = null }
    if (syncBarTimerRef.current) { clearTimeout(syncBarTimerRef.current); syncBarTimerRef.current = null }
    try {
      await fetch(`/api/orders/sync?accountId=${encodeURIComponent(selectedAccountId)}`, { method: 'DELETE' })
    } catch { /* ignore */ }
    setSyncing(false)
    setSyncStatus(null)
    setBmSyncStatus(null)
    setSyncError(null)
    setSsEnriching(false)
    setSsEnrichResult(null)
    setShowSyncBar(false)
  }

  async function confirmBackMarketOrder(order: Order) {
    setConfirmingBmId(order.id)
    try {
      const res = await fetch(`/api/orders/${order.id}/confirm-backmarket`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) { alert(`Confirm failed: ${data.error}`); return }
      // Update local state to reflect acceptance
      setOrders(prev => prev.map(o => o.id === order.id ? { ...o, orderStatus: 'Accepted' } : o))
    } catch (e) { alert(e instanceof Error ? e.message : 'Confirm failed') }
    finally { setConfirmingBmId(null) }
  }

  function handleSort(field: string) {
    if (field === 'latestShipDate') {
      // Dates column cycles: purchaseDate desc → latestShipDate asc → latestShipDate desc → purchaseDate desc
      if (sortBy === 'purchaseDate') {
        setSortBy('latestShipDate'); setSortDir('asc')
      } else if (sortBy === 'latestShipDate' && sortDir === 'asc') {
        setSortDir('desc')
      } else {
        setSortBy('purchaseDate'); setSortDir('desc')
      }
    } else if (sortBy === field) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortBy(field)
      setSortDir('asc')
    }
    setPage(1)
  }

  async function handleScanSerial(sn: string) {
    if (!sn.trim() || !selectedAccountId) return
    setScanLoading(true); setScanError(null)
    try {
      // 1. Look up the serial
      const lookupRes = await fetch(`/api/serials/lookup?sn=${encodeURIComponent(sn.trim())}`)
      if (!lookupRes.ok) {
        const j = await lookupRes.json().catch(() => ({}))
        throw new Error((j as { error?: string }).error ?? `Serial lookup failed (${lookupRes.status})`)
      }
      const serial: { status: string; product?: { sku: string }; grade?: { id: string } } = await lookupRes.json()
      if (serial.status !== 'IN_STOCK') throw new Error(`Serial "${sn.trim()}" is not in stock (status: ${serial.status})`)
      if (!serial.product?.sku) throw new Error(`Serial "${sn.trim()}" has no associated SKU`)

      // 2. Find matching order (pass gradeId to constrain graded items)
      const matchParams = new URLSearchParams({ sku: serial.product.sku, accountId: selectedAccountId })
      if (serial.grade?.id) matchParams.set('gradeId', serial.grade.id)
      const matchRes = await fetch(`/api/orders/match-by-sku?${matchParams}`)
      if (!matchRes.ok) {
        const j = await matchRes.json().catch(() => ({}))
        throw new Error((j as { error?: string }).error ?? `Order match failed (${matchRes.status})`)
      }
      const { match } = await matchRes.json()
      if (!match) throw new Error(`No awaiting order found for SKU "${serial.product.sku}"`)

      // 3. Open modal
      setShipByItemData({ order: match, serialNumber: sn.trim(), serialSku: serial.product.sku })
      setScanInput('')
    } catch (e) {
      setScanError(e instanceof Error ? e.message : 'Scan failed')
    } finally {
      setScanLoading(false)
    }
  }

  async function checkCancellations() {
    if (!selectedAccountId) return
    setCheckingCancels(true); setCancelCheckError(null); setCancelFlagged(null); setCancelCheckedCount(null); setCancelProgress(null)
    try {
      const resp = await fetch('/api/orders/check-cancellations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: selectedAccountId }),
      })

      // If the response is JSON (0 orders case), handle directly
      const ct = resp.headers.get('content-type') ?? ''
      if (ct.includes('application/json')) {
        const data = await resp.json()
        if (!resp.ok) throw new Error(data.error ?? 'Check failed')
        setCancelFlagged(data.flagged ?? [])
        setCancelCheckedCount(data.checked ?? 0)
        return
      }

      // SSE stream
      const reader = resp.body?.getReader()
      if (!reader) throw new Error('No response stream')
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        // Parse SSE lines
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          try {
            const evt = JSON.parse(line.slice(6))
            if (evt.type === 'debug') {
              console.log('[check-cancellations] API debug:', evt)
            } else if (evt.type === 'progress') {
              setCancelProgress(`Checking ${evt.checked} of ${evt.total}…`)
            } else if (evt.type === 'done') {
              setCancelFlagged(evt.flagged ?? [])
              setCancelCheckedCount(evt.checked ?? 0)
              if (evt._debug) setCancelDebug(evt._debug)
              setFetchKey(k => k + 1)
            } else if (evt.type === 'error') {
              throw new Error(evt.error)
            }
          } catch (parseErr) {
            if (parseErr instanceof Error && parseErr.message !== 'Check failed') {
              // Only rethrow if it's our explicit error, not a JSON parse issue
              if (line.slice(6).includes('"type":"error"')) throw parseErr
            }
          }
        }
      }
    } catch (err) {
      setCancelCheckError(err instanceof Error ? err.message : 'Check failed')
    } finally {
      setCheckingCancels(false)
      setCancelProgress(null)
    }
  }

  async function checkShipStationSync() {
    if (!selectedAccountId) return
    const useSelectedOnly = selectedOrderIds.size > 0
    const orderIds = useSelectedOnly ? Array.from(selectedOrderIds) : undefined
    const denominator = useSelectedOnly ? selectedOrderIds.size : 0
    setSsEnriching(true); setSsEnrichResult(null)
    setSsProgress(useSelectedOnly ? `0/${denominator} checked` : 'Starting…')
    try {
      const res = await fetch('/api/orders/enrich-shipstation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: selectedAccountId, orderIds }),
      })
      if (!res.ok) throw new Error('SS sync failed')
      const reader = res.body?.getReader()
      if (!reader) throw new Error('No stream')
      const decoder = new TextDecoder()
      let buffer = ''
      let finalResult: { enriched: number; addresses: number } | null = null
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''
        for (const line of lines) {
          if (!line.trim()) continue
          const evt = JSON.parse(line)
          if (evt.phase === 'fetching') setSsProgress('Fetching SS orders…')
          else if (evt.phase === 'fetched') setSsProgress(`Fetched ${evt.total} SS orders`)
          else if (evt.phase === 'progress') setSsProgress(`${evt.done}/${evt.total}`)
          else if (evt.phase === 'checking') setSsProgress(`Checking ${evt.checked} orders…`)
          else if (evt.phase === 'updating') setSsProgress(`Updating ${evt.done}/${evt.of}…`)
          else if (evt.phase === 'done') {
            finalResult = { enriched: evt.enriched, addresses: evt.addresses }
            setSsProgress('')
          } else if (evt.phase === 'error') throw new Error(evt.error)
        }
      }
      if (finalResult) {
        setSsEnrichResult(finalResult)
        if (finalResult.enriched > 0 || finalResult.addresses > 0) setFetchKey(k => k + 1)
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'SS check failed')
    } finally {
      setSsEnriching(false); setSsProgress('')
    }
  }

  // On mount or account change: reconnect to any in-progress sync so the
  // progress bar reappears even if the user navigated away mid-sync.
  useEffect(() => {
    if (!selectedAccountId) return
    if (pollRef.current || bmPollRef.current) return  // already polling

    const TEN_MIN = 10 * 60 * 1000
    let cancelled = false
    fetch(`/api/orders/sync?accountId=${encodeURIComponent(selectedAccountId)}`)
      .then(r => r.ok ? r.json() : null)
      .then((data: { amazon: SyncJob | null; backmarket: SyncJob | null } | null) => {
        if (cancelled || !data) return
        const { amazon, backmarket } = data
        const isActive = (j: SyncJob | null) =>
          j && (j.status === 'PENDING' || j.status === 'RUNNING') && Date.now() - new Date(j.startedAt).getTime() < TEN_MIN

        const hasAmazon = isActive(amazon)
        const hasBM = isActive(backmarket)
        if (!hasAmazon && !hasBM) return

        // Resume polling
        setSyncing(true)
        setShowSyncBar(true)
        if (syncBarTimerRef.current) { clearTimeout(syncBarTimerRef.current); syncBarTimerRef.current = null }

        let amazonDone = !hasAmazon
        let bmDone = !hasBM

        const checkAllDone = () => {
          if (amazonDone && bmDone) {
            setSyncing(false)
            setFetchKey(k => k + 1)
            dismissSyncBarLater()
          }
        }

        if (hasAmazon && amazon) {
          setSyncStatus(amazon)
          startPollForJob(amazon.id, pollRef, setSyncStatus, () => { amazonDone = true; checkAllDone() }, 'Amazon sync failed')
        }
        if (hasBM && backmarket) {
          setBmSyncStatus(backmarket)
          startPollForJob(backmarket.id, bmPollRef, setBmSyncStatus, () => { bmDone = true; checkAllDone() }, 'BM sync failed')
        }
      })
      .catch(() => { /* ignore errors during reconnect probe */ })

    return () => { cancelled = true }
  }, [selectedAccountId])

  async function handleUnprocess(order: Order) {
    const orderLabel = order.olmNumber != null ? `OLM-${order.olmNumber}` : order.amazonOrderId
    if (!confirm(`Unprocess order ${orderLabel}? This will release the reserved inventory.`)) return
    setUnprocessingId(order.id)
    try {
      await apiPost(`/api/orders/${order.id}/unprocess`, {})
      setFetchKey(k => k + 1)
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to unprocess order') }
    finally { setUnprocessingId(null) }
  }

  async function handleCancel(order: Order) {
    const orderLabel = order.olmNumber != null ? `OLM-${order.olmNumber}` : order.amazonOrderId
    const hasReservations = order.workflowStatus === 'PROCESSING' || order.workflowStatus === 'AWAITING_VERIFICATION'
    const msg = hasReservations
      ? `Cancel order ${orderLabel}? This will release the reserved inventory and cannot be undone.`
      : `Cancel order ${orderLabel}? This cannot be undone.`
    if (!confirm(msg)) return
    setCancellingId(order.id)
    try {
      await apiPost(`/api/orders/${order.id}/cancel`, {})
      setFetchKey(k => k + 1)
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to cancel order') }
    finally { setCancellingId(null) }
  }

  async function handleBulkCancel() {
    const ids = [...selectedOrderIds].filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.orderSource !== 'wholesale' && (o.workflowStatus === 'PENDING' || o.workflowStatus === 'PROCESSING')
    })
    if (ids.length === 0) return
    const hasProcessed = ids.some(id => orders.find(x => x.id === id)?.workflowStatus === 'PROCESSING')
    const msg = hasProcessed
      ? `Cancel ${ids.length} order${ids.length !== 1 ? 's' : ''}? This will release reserved inventory and cannot be undone.`
      : `Cancel ${ids.length} order${ids.length !== 1 ? 's' : ''}? This cannot be undone.`
    if (!confirm(msg)) return
    setBulkCancelling(true)
    setBulkCancelResult(null)
    try {
      const res = await apiPost('/api/orders/bulk-cancel', { orderIds: ids })
      const data = res as { succeeded: number; failed: number; results: { orderId: string; success: boolean; error?: string }[] }
      const errors = data.results
        .filter(r => !r.success)
        .map(r => {
          const o = orders.find(x => x.id === r.orderId)
          const label = o?.olmNumber != null ? `OLM-${o.olmNumber}` : o?.amazonOrderId ?? r.orderId
          return `${label}: ${r.error}`
        })
      setBulkCancelResult({ cancelled: data.succeeded, total: ids.length, errors })
      setSelectedOrderIds(new Set())
      setFetchKey(k => k + 1)
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Bulk cancel failed')
    } finally {
      setBulkCancelling(false)
    }
  }

  // Flag the selected UNSHIPPED orders for the warehouse to enter weight & dims.
  async function requestWeightDims() {
    const ids = Array.from(selectedOrderIds).filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.workflowStatus !== 'SHIPPED' && o.workflowStatus !== 'CANCELLED'
    })
    if (ids.length === 0) return
    setRequestingWeightDims(true)
    try {
      await apiPost('/api/orders/weight-dims-request', { orderIds: ids, requested: true })
      const now = new Date().toISOString()
      setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, weightDimsRequested: true, weightDimsRequestedAt: now } : o))
      setSelectedOrderIds(new Set())
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Failed to request weight & dims')
    } finally {
      setRequestingWeightDims(false)
    }
  }

  // Clear the weight-&-dims request on a single order.
  async function clearWeightDimsRequest(order: Order) {
    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, weightDimsRequested: false } : o))
    try {
      await apiPost('/api/orders/weight-dims-request', { orderIds: [order.id], requested: false })
    } catch { setFetchKey(k => k + 1) }
  }

  // Flag the selected UNSHIPPED orders so the warehouse knows to serialize them.
  async function requestPleaseSerialize() {
    const ids = Array.from(selectedOrderIds).filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.workflowStatus !== 'SHIPPED' && o.workflowStatus !== 'CANCELLED'
    })
    if (ids.length === 0) return
    setRequestingSerialize(true)
    try {
      await apiPost('/api/orders/please-serialize', { orderIds: ids, requested: true })
      const now = new Date().toISOString()
      setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, pleaseSerialize: true, pleaseSerializeAt: now } : o))
      setSelectedOrderIds(new Set())
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Failed to mark please serialize')
    } finally {
      setRequestingSerialize(false)
    }
  }

  // Clear the please-serialize request on a single order.
  async function clearPleaseSerialize(order: Order) {
    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, pleaseSerialize: false } : o))
    try {
      await apiPost('/api/orders/please-serialize', { orderIds: [order.id], requested: false })
    } catch { setFetchKey(k => k + 1) }
  }

  // Warehouse person saves the free-form weight & dims text for one order.
  async function saveWeightDimsText(order: Order, text: string) {
    const trimmed = text.trim()
    if ((order.weightDimsText ?? '') === trimmed) return
    setSavingWeightDimsId(order.id)
    try {
      const res = await apiPost<{ weightDimsText: string | null; weightDimsEnteredAt: string | null }>(
        `/api/orders/${order.id}/weight-dims`, { text: trimmed })
      setOrders(prev => prev.map(o => o.id === order.id
        ? { ...o, weightDimsText: res.weightDimsText, weightDimsEnteredAt: res.weightDimsEnteredAt } : o))
    } catch (e) {
      alert(e instanceof Error ? e.message : 'Failed to save weight & dims')
    } finally {
      setSavingWeightDimsId(null)
    }
  }

  async function handleReinstate(order: Order) {
    const orderLabel = order.olmNumber != null ? `OLM-${order.olmNumber}` : order.amazonOrderId
    if (!confirm(`Reinstate order ${orderLabel}? It will move back to Pending.`)) return
    setReinstatingId(order.id)
    try {
      await apiPost(`/api/orders/${order.id}/reinstate`, {})
      setFetchKey(k => k + 1)
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to reinstate order') }
    finally { setReinstatingId(null) }
  }


  // Orders eligible for batch label creation
  const batchEligible = useMemo(
    () => Array.from(selectedOrderIds).filter(id => {
      const o = orders.find(x => x.id === id)
      if (!o || o.presetRateError) return false
      if (!(o.presetRateId || o.presetRateCarrier || o.presetRateAmount)) return false
      // Exclude serialized orders — they must use Manual Ship
      const totalSerializable = o.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
      const assigned = o.serialAssignments?.length ?? 0
      if (totalSerializable > 0 && assigned >= totalSerializable) return false
      return true
    }),
    [selectedOrderIds, orders],
  )

  async function handlePrintLabel(orderId: string) {
    if (!(await confirmReprint(orderId))) return
    try {
      const res  = await fetch(`/api/orders/${orderId}/label`)
      if (!res.ok) { alert('No label found for this order'); return }
      const data = await res.json() as { labelData: string; labelFormat: string }

      if (data.labelFormat === 'zpl') {
        // ZPL: download as file (thermal printer firmware reads raw ZPL)
        downloadLabelData(data.labelData, data.labelFormat, `label-${orderId}`)
      } else {
        // PDF/PNG: open in browser
        const mime = data.labelFormat === 'pdf' ? 'application/pdf' : 'image/png'
        const blob = new Blob(
          [Uint8Array.from(atob(data.labelData), c => c.charCodeAt(0))],
          { type: mime },
        )
        window.open(URL.createObjectURL(blob), '_blank')
      }
    } catch { alert('Failed to fetch label') }
  }

  async function handleVoidLabel(order: Order) {
    const isShipped = order.workflowStatus === 'SHIPPED'
    const msg = isShipped
      ? `Void the label for shipped order ${order.amazonOrderId}?\n\nThis will undo serial assignments, restore serials to IN_STOCK, and move the order back to Unshipped.`
      : `Void the shipping label for order ${order.amazonOrderId}?\n\nThe order will move back to Unshipped so you can create a new label.`
    if (!confirm(msg)) return
    setVoidingId(order.id)
    try {
      const res = await fetch(`/api/orders/${order.id}/void-label`, { method: 'POST' })
      const data = await res.json() as { error?: string }
      if (!res.ok) { alert(`Void failed: ${data.error}`); return }
      setFetchKey(k => k + 1)
      setVoidSuccessMsg(`Label voided for order ${order.amazonOrderId} — order moved back to Unshipped.`)
      setTimeout(() => setVoidSuccessMsg(null), 5000)
    } catch { alert('Failed to void label') }
    finally { setVoidingId(null) }
  }

  async function handleBmShip(order: Order) {
    setBmShippingId(order.id); setBmShipError(null)
    try {
      const res = await fetch(`/api/orders/${order.id}/bm-ship`, { method: 'POST' })
      const data = await res.json() as { shipped?: boolean; error?: string }
      if (!res.ok) { setBmShipError(data.error ?? 'Ship failed'); return }
      setFetchKey(k => k + 1) // refresh list — order will move to shipped tab
    } catch { setBmShipError('Failed to ship on BackMarket') }
    finally { setBmShippingId(null) }
  }

  async function handleBulkProcess() {
    if (selectedOrderIds.size === 0) return
    // Only process Amazon pending orders
    const pendingAmazonIds = [...selectedOrderIds].filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.orderSource !== 'wholesale' && o.workflowStatus === 'PENDING'
    })
    if (pendingAmazonIds.length === 0) return

    setBulkProcessing(true)
    try {
      // Fetch inventory for all selected orders in parallel
      const inventoryResults = await Promise.all(
        pendingAmazonIds.map(orderId =>
          fetch(`/api/orders/${orderId}/inventory`)
            .then(r => r.json() as Promise<OrderInventoryData>)
            .then(data => ({ orderId, data }))
            .catch(() => ({ orderId, data: null }))
        )
      )

      const orderInventories: BulkOrderInventory[] = inventoryResults
        .filter(r => r.data !== null)
        .map(r => {
          const data = r.data!
          const order = orders.find(o => o.id === r.orderId)
          // An order is "all FG" if every item has a grade-matching FG location with enough stock
          const allFG = data.items.every(item => {
            if (!item.productId) return false
            return item.locations.some(l =>
              l.isFinishedGoods && l.qty >= item.quantityOrdered
              && (item.gradeId ? l.gradeId === item.gradeId : true)
            )
          })
          // Build asinMap from original order items
          const asinMap: Record<string, string | null> = {}
          for (const item of data.items) {
            const orig = order?.items.find(oi => oi.id === item.orderItemId)
            asinMap[item.orderItemId] = orig?.asin ?? null
          }
          return {
            orderId:      r.orderId,
            amazonOrderId: order?.amazonOrderId ?? r.orderId,
            items:        data.items,
            asinMap,
            allFG,
          }
        })

      if (orderInventories.length === 0) return
      setBulkOrderInventories(orderInventories)
    } finally {
      setBulkProcessing(false)
    }
  }

  async function applyPreset() {
    if (!selectedPresetId || selectedOrderIds.size === 0 || !selectedAccountId) return
    const ids = [...selectedOrderIds]
    setApplyingPreset(true)
    setApplyPresetResult(null)
    setRatingOrderIds(new Set(ids))

    try {
      const res = await fetch('/api/orders/apply-preset', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ presetId: selectedPresetId, orderIds: ids, accountId: selectedAccountId, shipDate: presetShipDate }),
      })

      // Non-streaming error response (setup failures before stream starts)
      if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json()
        throw new Error(data.error ?? `${res.status}`)
      }

      // Read SSE stream
      const reader  = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer    = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })

        // SSE messages are separated by double newlines
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''

        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data: ')) continue
          try {
            const event = JSON.parse(line.slice(6)) as {
              type: 'rate' | 'done' | 'error'
              orderId?: string
              amazonOrderId?: string
              olmNumber?: number | null
              rateAmount?: number | null
              rateCarrier?: string | null
              rateService?: string | null
              rateId?: string | null
              error?: string | null
              applied?: number
              total?: number
              errors?: { orderId: string; amazonOrderId: string; error: string }[]
            }

            if (event.type === 'rate' && event.orderId) {
              // Update this order's rate fields in-place so the column updates immediately
              setOrders(prev => prev.map(o =>
                o.id === event.orderId
                  ? {
                      ...o,
                      presetRateAmount:    event.rateAmount != null ? String(event.rateAmount) : null,
                      presetRateCarrier:   event.rateCarrier ?? null,
                      presetRateService:   event.rateService ?? null,
                      presetRateId:        event.rateId ?? null,
                      presetRateError:     event.error ?? null,
                      presetRateCheckedAt: new Date().toISOString(),
                    }
                  : o,
              ))
              // Remove from the "rating" set so the spinner goes away for this row
              setRatingOrderIds(prev => { const n = new Set(prev); n.delete(event.orderId!); return n })
            }

            if (event.type === 'done') {
              setApplyPresetResult({
                applied: event.applied ?? 0,
                total:   event.total   ?? ids.length,
                errors:  event.errors  ?? [],
              })
            }

            if (event.type === 'error') {
              throw new Error(event.error ?? 'Unknown error')
            }
          } catch (parseErr) {
            // Ignore malformed events; continue reading
            if (parseErr instanceof SyntaxError) continue
            throw parseErr
          }
        }
      }
    } catch (e) {
      setApplyPresetResult({ applied: 0, total: ids.length, errors: [{ orderId: '', amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally {
      setApplyingPreset(false)
      setRatingOrderIds(new Set())
    }
  }

  async function applyPackagePreset() {
    if (!selectedPackagePresetId || selectedOrderIds.size === 0 || !selectedAccountId) return
    const ids = [...selectedOrderIds]
    setApplyingPackagePreset(true)
    setApplyPkgResult(null)
    setPkgRatingOrderIds(new Set(ids))

    try {
      const res = await fetch('/api/orders/apply-package-preset', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ presetId: selectedPackagePresetId, orderIds: ids, accountId: selectedAccountId, shipDate: presetShipDate }),
      })

      if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json()
        throw new Error(data.error ?? `${res.status}`)
      }

      const reader  = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer    = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''

        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data: ')) continue
          try {
            const event = JSON.parse(line.slice(6)) as {
              type: 'rate' | 'done' | 'error'
              orderId?: string; rateAmount?: number | null; rateCarrier?: string | null
              rateService?: string | null; rateId?: string | null; error?: string | null
              applied?: number; total?: number; errors?: { orderId: string; amazonOrderId: string; error: string }[]
            }

            if (event.type === 'rate' && event.orderId) {
              setOrders(prev => prev.map(o =>
                o.id === event.orderId
                  ? { ...o,
                      presetRateAmount:    event.rateAmount != null ? String(event.rateAmount) : null,
                      presetRateCarrier:   event.rateCarrier   ?? null,
                      presetRateService:   event.rateService   ?? null,
                      presetRateId:        event.rateId        ?? null,
                      presetRateError:     event.error         ?? null,
                      presetRateCheckedAt: new Date().toISOString(),
                    }
                  : o,
              ))
              setPkgRatingOrderIds(prev => { const n = new Set(prev); n.delete(event.orderId!); return n })
            }

            if (event.type === 'done') {
              setApplyPkgResult({ applied: event.applied ?? 0, total: event.total ?? ids.length, errors: event.errors ?? [] })
            }

            if (event.type === 'error') throw new Error(event.error ?? 'Unknown error')
          } catch (parseErr) {
            if (parseErr instanceof SyntaxError) continue
            throw parseErr
          }
        }
      }
    } catch (e) {
      setApplyPkgResult({ applied: 0, total: ids.length, errors: [{ orderId: '', amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally {
      setApplyingPackagePreset(false)
      setPkgRatingOrderIds(new Set())
    }
  }

  async function applyDefaultPackagePresets() {
    if (selectedOrderIds.size === 0 || !selectedAccountId) return
    const ids = [...selectedOrderIds]
    setApplyingDefaultPresets(true)
    setApplyDefaultResult(null)
    setDefaultPresetApplyingIds(new Set(ids))

    try {
      const res = await fetch('/api/orders/apply-default-package-presets', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ orderIds: ids, accountId: selectedAccountId }),
      })

      if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json()
        throw new Error(data.error ?? `${res.status}`)
      }

      const reader  = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer    = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''

        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data: ')) continue
          try {
            const event = JSON.parse(line.slice(6)) as {
              type: 'applied' | 'done' | 'error'
              orderId?: string; presetId?: string | null; presetName?: string | null
              error?: string | null
              applied?: number; total?: number; skipped?: number
              errors?: { orderId: string; amazonOrderId: string; error: string }[]
            }

            if (event.type === 'applied' && event.orderId) {
              setOrders(prev => prev.map(o =>
                o.id === event.orderId
                  ? {
                      ...o,
                      appliedPackagePresetId: event.presetId ?? null,
                      appliedPackagePreset: event.presetId && event.presetName
                        ? { id: event.presetId, name: event.presetName }
                        : o.appliedPackagePreset,
                    }
                  : o,
              ))
              setDefaultPresetApplyingIds(prev => { const n = new Set(prev); n.delete(event.orderId!); return n })
            }

            if (event.type === 'done') {
              setApplyDefaultResult({ applied: event.applied ?? 0, total: event.total ?? ids.length, skipped: event.skipped ?? 0, errors: event.errors ?? [] })
            }

            if (event.type === 'error') throw new Error(event.error ?? 'Unknown error')
          } catch (parseErr) {
            if (parseErr instanceof SyntaxError) continue
            throw parseErr
          }
        }
      }
    } catch (e) {
      setApplyDefaultResult({ applied: 0, total: ids.length, skipped: 0, errors: [{ orderId: '', amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally {
      setApplyingDefaultPresets(false)
      setDefaultPresetApplyingIds(new Set())
    }
  }

  async function rateShopAppliedPresets() {
    if (selectedOrderIds.size === 0 || !selectedAccountId) return
    const ids = [...selectedOrderIds]
    setRateShoppingApplied(true)
    setRateShopAppliedResult(null)
    setRateShopAppliedIds(new Set(ids))

    try {
      const res = await fetch('/api/orders/rate-shop-applied-presets', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ orderIds: ids, accountId: selectedAccountId, shipDate: presetShipDate, fedexDirectOnly, carrierFilter: bulkCarrier }),
      })

      if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
        const data = await res.json()
        throw new Error(data.error ?? `${res.status}`)
      }

      const reader  = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer    = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''

        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data: ')) continue
          try {
            const event = JSON.parse(line.slice(6)) as {
              type: 'rate' | 'done' | 'error'
              orderId?: string; rateAmount?: number | null; rateCarrier?: string | null
              rateService?: string | null; rateId?: string | null; error?: string | null
              applied?: number; total?: number; skipped?: number
              errors?: { orderId: string; amazonOrderId: string; error: string }[]
            }

            if (event.type === 'rate' && event.orderId) {
              setOrders(prev => prev.map(o =>
                o.id === event.orderId
                  ? {
                      ...o,
                      presetRateAmount:    event.rateAmount != null ? String(event.rateAmount) : null,
                      presetRateCarrier:   event.rateCarrier   ?? null,
                      presetRateService:   event.rateService   ?? null,
                      presetRateId:        event.rateId        ?? null,
                      presetRateError:     event.error         ?? null,
                      presetRateCheckedAt: new Date().toISOString(),
                    }
                  : o,
              ))
              setRateShopAppliedIds(prev => { const n = new Set(prev); n.delete(event.orderId!); return n })
            }

            if (event.type === 'done') {
              setRateShopAppliedResult({ applied: event.applied ?? 0, total: event.total ?? ids.length, skipped: event.skipped ?? 0, errors: event.errors ?? [] })
            }

            if (event.type === 'error') throw new Error(event.error ?? 'Unknown error')
          } catch (parseErr) {
            if (parseErr instanceof SyntaxError) continue
            throw parseErr
          }
        }
      }
    } catch (e) {
      setRateShopAppliedResult({ applied: 0, total: ids.length, skipped: 0, errors: [{ orderId: '', amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally {
      setRateShoppingApplied(false)
      setRateShopAppliedIds(new Set())
    }
  }

  // Back Market shipping logic — evaluate if/then rulesets on the selected BM
  // orders and set each matching order's carrier/service + rate (then you buy).
  // Streams per-order results so the grid shows each rating as it lands.
  async function applyBmRules() {
    const ids = Array.from(selectedOrderIds)
    if (ids.length === 0) return
    setApplyingBmRules(true)
    setRateShopAppliedIds(new Set(ids))
    const toastId = toast.loading(`Applying BM shipping rules… (0/${ids.length})`)
    let applied = 0, skipped = 0, done = 0
    try {
      const res = await fetch('/api/orders/apply-shipping-rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderIds: ids }),
      })
      if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
        throw new Error((await res.json().catch(() => ({}))).error ?? `${res.status}`)
      }
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done: streamDone, value } = await reader.read()
        if (streamDone) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''
        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data: ')) continue
          let ev: { type: string; orderId?: string; applied?: boolean; rateAmount?: number | null; rateCarrier?: string | null; rateService?: string | null; rateId?: string | null; error?: string | null; total?: number }
          try { ev = JSON.parse(line.slice(6)) } catch { continue }
          if (ev.type === 'rate' && ev.orderId) {
            done++
            if (ev.applied) applied++; else skipped++
            setOrders(prev => prev.map(o => o.id !== ev.orderId ? o : {
              ...o,
              presetRateAmount: ev.rateAmount != null ? String(ev.rateAmount) : null,
              presetRateCarrier: ev.rateCarrier ?? null,
              presetRateService: ev.rateService ?? null,
              presetRateId: ev.rateId ?? null,
              presetRateError: ev.applied ? null : (ev.error ?? null),
              presetRateCheckedAt: new Date().toISOString(),
            }))
            setRateShopAppliedIds(prev => { const n = new Set(prev); n.delete(ev.orderId!); return n })
            toast.loading(`Applying BM shipping rules… (${done}/${ids.length})`, { id: toastId })
          }
          if (ev.type === 'error') throw new Error(ev.error ?? 'Failed')
        }
      }
      toast.success(`${applied}/${ids.length} rated · ${skipped} skipped (no rule matched)`, { id: toastId })
      setSelectedOrderIds(new Set())
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to apply rules', { id: toastId })
    } finally {
      setApplyingBmRules(false)
      setRateShopAppliedIds(new Set())
    }
  }

  function orderTotal(order: Order) {
    if (order.orderTotal) return fmt(order.orderTotal, order.currency)
    let sum = 0
    for (const item of order.items) if (item.itemPrice) sum += parseFloat(item.itemPrice) // itemPrice = line total
    return sum > 0 ? fmt(String(sum), order.currency) : '—'
  }

  const showProcessCol      = activeTab === 'pending'
  const showShipCol         = activeTab === 'unshipped'
  const showVerifyCol       = activeTab === 'awaiting'
  const showReinstateCol    = activeTab === 'cancelled'
  const showShippedPrintCol = activeTab === 'shipped'
  const showActionCol       = showProcessCol || showShipCol || showVerifyCol || showReinstateCol || showShippedPrintCol
  const colSpan             = 8 + (showActionCol ? 1 : 0)

  // Amazon ship-by dates use Pacific time (e.g. stored as 2026-02-28T07:59:59Z = Feb 27 11:59pm PST).
  // Always evaluate ship-by dates in Pacific time to match Amazon's intent.
  function pstDateStr(isoString: string): string {
    // Returns 'YYYY-MM-DD' in Pacific time
    return new Date(isoString).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  }
  function shipByDiff(isoString: string): number {
    const shipPst = pstDateStr(isoString)
    const todayPst = pstDateStr(new Date().toISOString())
    const [sy, sm, sd] = shipPst.split('-').map(Number)
    const [ty, tm, td] = todayPst.split('-').map(Number)
    return Math.round((new Date(sy, sm - 1, sd).getTime() - new Date(ty, tm - 1, td).getTime()) / 86400000)
  }

  // Orders due out today or overdue (from server — counts ALL unshipped orders, not just current page)
  const dueCount = tabCounts?.dueOutToday ?? 0

  // Merge Amazon + wholesale orders, sorted client-side
  const displayOrders = useMemo(() => {
    let merged = [...orders, ...wholesaleOrders]
    // Pkg preset filter
    if (filterPkgPreset === 'assigned') merged = merged.filter(o => o.appliedPackagePresetId)
    else if (filterPkgPreset === 'unassigned') merged = merged.filter(o => !o.appliedPackagePresetId)
    // Prime filter
    if (filterPrime) merged = merged.filter(o => o.isPrime)
    // Multi-quantity filter — orders totalling more than one unit across all lines
    if (filterMultiQty) merged = merged.filter(o => o.items.reduce((s, i) => s + (i.quantityOrdered ?? 0), 0) > 1)

    // For wholesale orders, use lastUpdateDate (approval time) so recently approved orders sort to the top
    const effectiveDate = (o: Order) =>
      o.orderSource === 'wholesale' ? new Date(o.lastUpdateDate ?? o.purchaseDate).getTime() : new Date(o.purchaseDate).getTime()

    return merged.sort((a, b) => {
      let cmp = 0
      switch (sortBy) {
        case 'sku': {
          const skuA = a.items[0]?.sellerSku ?? ''
          const skuB = b.items[0]?.sellerSku ?? ''
          cmp = skuA.localeCompare(skuB)
          break
        }
        case 'olmNumber':
          cmp = (a.olmNumber ?? 0) - (b.olmNumber ?? 0)
          break
        case 'orderTotal':
          cmp = parseFloat(a.orderTotal ?? '0') - parseFloat(b.orderTotal ?? '0')
          break
        case 'shipToName':
          cmp = (a.shipToName ?? a.wholesaleCustomerName ?? '').localeCompare(b.shipToName ?? b.wholesaleCustomerName ?? '')
          break
        case 'shipToState':
          cmp = (a.shipToState ?? '').localeCompare(b.shipToState ?? '')
          break
        case 'workflowStatus':
          cmp = (a.workflowStatus ?? '').localeCompare(b.workflowStatus ?? '')
          break
        case 'presetRateAmount': {
          const rA = a.presetRateAmount != null ? parseFloat(a.presetRateAmount) : null
          const rB = b.presetRateAmount != null ? parseFloat(b.presetRateAmount) : null
          if (rA == null && rB == null) cmp = 0
          else if (rA == null) cmp = 1
          else if (rB == null) cmp = -1
          else cmp = rA - rB
          break
        }
        case 'latestShipDate': {
          const dA = a.latestShipDate ? new Date(a.latestShipDate).getTime() : null
          const dB = b.latestShipDate ? new Date(b.latestShipDate).getTime() : null
          // Nulls always sort to the end regardless of direction
          if (dA == null && dB == null) cmp = 0
          else if (dA == null) return 1
          else if (dB == null) return -1
          else cmp = dA - dB
          break
        }
        default: // purchaseDate
          cmp = effectiveDate(a) - effectiveDate(b)
          break
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [orders, wholesaleOrders, sortBy, sortDir, filterPkgPreset, filterPrime, filterMultiQty])

  // BM shipping rules apply only to Back Market orders — gate the button so it's
  // enabled only when every selected order is a Back Market order.
  const selectedAllBackmarket = useMemo(() => {
    if (selectedOrderIds.size === 0) return false
    const byId = new Map(displayOrders.map(o => [o.id, o]))
    return Array.from(selectedOrderIds).every(id => byId.get(id)?.orderSource === 'backmarket')
  }, [selectedOrderIds, displayOrders])

  // ── Drag-to-select: press on a row's checkbox cell and drag up/down to select
  // (or deselect) a contiguous range without clicking each box individually. The
  // anchor row's current state decides the mode; the selection outside the dragged
  // range is preserved (snapshotted at drag start) so dragging back shrinks it.
  const dragState = useRef<{ mode: 'select' | 'deselect'; anchorIdx: number; base: Set<string> } | null>(null)
  const [dragging, setDragging] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)       // the orders table's scroll viewport
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  // True once the pointer actually moves after mousedown — distinguishes a real
  // range-drag from a plain click. Gates the edge auto-scroll so a stationary
  // click near the viewport's top/bottom edge can't nudge-scroll and sweep in the
  // adjacent row (the "click selects this row + the one above" bug).
  const dragMovedRef = useRef(false)

  const applyDragRange = useCallback((toIdx: number) => {
    const st = dragState.current
    if (!st) return
    const [a, b] = st.anchorIdx <= toIdx ? [st.anchorIdx, toIdx] : [toIdx, st.anchorIdx]
    const rangeIds = displayOrders.slice(a, b + 1).map(o => o.id)
    const next = new Set(st.base)
    if (st.mode === 'select') rangeIds.forEach(id => next.add(id))
    else rangeIds.forEach(id => next.delete(id))
    setSelectedOrderIds(next)
  }, [displayOrders])

  const startRowDrag = useCallback((rowIdx: number, e: React.MouseEvent) => {
    if (e.button !== 0) return // left button only
    const id = displayOrders[rowIdx]?.id
    if (id == null) return
    dragState.current = {
      mode: selectedOrderIds.has(id) ? 'deselect' : 'select',
      anchorIdx: rowIdx,
      base: new Set(selectedOrderIds),
    }
    pointerRef.current = { x: e.clientX, y: e.clientY }
    dragMovedRef.current = false
    setDragging(true)
    applyDragRange(rowIdx) // toggle the anchor row immediately (handles plain clicks too)
    e.preventDefault() // suppress native text selection while dragging
  }, [displayOrders, selectedOrderIds, applyDragRange])

  const extendRowDrag = useCallback((rowIdx: number) => {
    // Only extend on a genuine drag (pointer actually moved). Selecting the first
    // row reveals the bulk-action bar above the grid, which pushes the list down;
    // the row that was above then slides under a STATIONARY cursor and fires a
    // mouseenter — with no mousemove. Without this guard that phantom enter swept
    // in the row above on every plain click.
    if (dragState.current && dragMovedRef.current) applyDragRange(rowIdx)
  }, [applyDragRange])

  useEffect(() => {
    const end = () => { dragState.current = null; setDragging(false) }
    window.addEventListener('mouseup', end)
    return () => window.removeEventListener('mouseup', end)
  }, [])

  // Edge auto-scroll while dragging: when the pointer nears the top/bottom of the
  // scroll viewport, scroll it so rows that were off-screen when the drag began
  // come into view and get swept into the selection. A rAF loop keeps scrolling
  // even while the pointer is held still at the edge; after each scroll we locate
  // the row now under the pointer and extend the range to it.
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: MouseEvent) => { dragMovedRef.current = true; pointerRef.current = { x: e.clientX, y: e.clientY } }
    window.addEventListener('mousemove', onMove)
    let raf = 0
    const EDGE = 64, MAX_SPEED = 22
    const tick = () => {
      const el = scrollRef.current, p = pointerRef.current
      // Only auto-scroll once a real drag is underway — never on a stationary click.
      if (el && p && dragMovedRef.current) {
        const rect = el.getBoundingClientRect()
        let dy = 0
        if (p.y < rect.top + EDGE) dy = -MAX_SPEED * Math.min(1, (rect.top + EDGE - p.y) / EDGE)
        else if (p.y > rect.bottom - EDGE) dy = MAX_SPEED * Math.min(1, (p.y - (rect.bottom - EDGE)) / EDGE)
        if (dy !== 0) {
          const before = el.scrollTop
          el.scrollTop += dy
          if (el.scrollTop !== before) {
            const clampedY = Math.max(rect.top + 2, Math.min(rect.bottom - 2, p.y))
            const under = document.elementFromPoint(p.x, clampedY) as HTMLElement | null
            const rowEl = under?.closest('[data-row-idx]') as HTMLElement | null
            if (rowEl) {
              const idx = Number(rowEl.getAttribute('data-row-idx'))
              if (!Number.isNaN(idx)) extendRowDrag(idx)
            }
          }
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { window.removeEventListener('mousemove', onMove); cancelAnimationFrame(raf) }
  }, [dragging, extendRowDrag])

  // Status badge helper
  function statusBadge(status: string) {
    const cls =
      status === 'Unshipped'  ? 'bg-orange-100 text-orange-800' :
      status === 'Shipped'    ? 'bg-green-100  text-green-800'  :
      status === 'Pending'    ? 'bg-yellow-100 text-yellow-800' :
      'bg-gray-100 text-gray-700'
    return <span className={clsx('inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium', cls)}>{status}</span>
  }

  const shippedTodayCount = tabCounts?.shippedToday ?? 0

  return (
    <div className="flex flex-col h-full relative bg-[#F4F7FB]">
      <div className="px-6 pt-3 pb-2 flex items-start justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-gray-900">Order Fulfillment</h1>
          <p className="text-sm text-gray-500 mt-0.5">Manage orders through the fulfillment pipeline — process, serialize, verify, and ship.</p>
        </div>
        <div className="flex items-center gap-2.5 bg-white border border-green-100 shadow-sm rounded-full px-3.5 py-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-green-50">
            <Truck size={14} className="text-green-600" />
          </span>
          <span className="text-xs font-medium text-green-700">Shipped Today</span>
          <span className="text-sm font-bold text-green-800 tabular-nums">{shippedTodayCount}</span>
        </div>
      </div>

      {/* Modals */}
      {showPresetModal && <PresetManagementModal onClose={() => setShowPresetModal(false)} onChange={fetchPresets} />}
      {showPackagePresetModal && <PackagePresetManagementModal onClose={() => setShowPackagePresetModal(false)} onChange={fetchPackagePresets} />}
      {showAutoProcessModal && isAdmin && (
        <AutoProcessSettingsModal
          onClose={() => { setShowAutoProcessModal(false); refreshAutoProcessStatus() }}
          onEnabledChange={onAutoProcessEnabledChange}
          activity={autoProcessActivity}
        />
      )}
      {detailOrder  && <OrderDetailModal  order={detailOrder}  onClose={() => setDetailOrder(null)}
          onOpenLabels={() => setUploadLabelsOrder(detailOrder)}
          onSkuChanged={(itemId, patch) => setOrders(prev => prev.map(o => o.id !== detailOrder.id ? o : {
            ...o, items: o.items.map(i => i.id === itemId
              ? { ...i, sellerSku: patch.sellerSku, title: patch.title ?? i.title, gradeId: patch.gradeId, internalSku: patch.internalSku, mappedGradeName: patch.mappedGradeName }
              : i),
          }))}
          onAddressUpdated={(patch) => {
            setOrders(prev => prev.map(o => o.id === detailOrder.id ? { ...o, ...patch } : o))
            setDetailOrder(prev => prev ? { ...prev, ...patch } : prev)
          }}
        />}
      {showConnectSS && <ConnectSSModal onConnected={acct => { setSSAccount(acct); setShowConnectSS(false) }} onClose={() => setShowConnectSS(false)} />}
      {processOrder && <ProcessOrderModal order={processOrder} onClose={() => setProcessOrder(null)} onProcessed={() => { setProcessOrder(null); setFetchKey(k => k + 1) }} />}
      {bulkOrderInventories && (
        <BulkProcessModal
          orderInventories={bulkOrderInventories}
          onClose={() => setBulkOrderInventories(null)}
          onProcessed={() => { setBulkOrderInventories(null); setSelectedOrderIds(new Set()); setFetchKey(k => k + 1) }}
        />
      )}
      {verifyOrder  && <VerifyOrderModal  order={verifyOrder}  onClose={() => setVerifyOrder(null)}  onVerified={() => { setVerifyOrder(null); setFetchKey(k => k + 1) }} />}
      {uploadLabelsOrder && <UploadLabelsModal order={uploadLabelsOrder} onClose={() => setUploadLabelsOrder(null)}
          onFinalized={() => { setUploadLabelsOrder(null); setDetailOrder(null); setFetchKey(k => k + 1) }}
          onUploadedChange={n => setOrders(prev => prev.map(o => o.id !== uploadLabelsOrder.id ? o : { ...o, _count: { ...o._count, labelUploads: n } }))}
        />}
      {shipByItemData && (
        <ShipByItemModal
          order={shipByItemData.order}
          serialNumber={shipByItemData.serialNumber}
          serialSku={shipByItemData.serialSku}
          onClose={() => setShipByItemData(null)}
          onComplete={() => { setShipByItemData(null); setFetchKey(k => k + 1) }}
        />
      )}
      {wholesaleProcessOrder && <WholesaleProcessModal order={wholesaleProcessOrder} onClose={() => setWholesaleProcessOrder(null)} onProcessed={() => { setWholesaleProcessOrder(null); setFetchKey(k => k + 1) }} />}
      {wholesaleShipOrder && <WholesaleShipModal order={wholesaleShipOrder} onClose={() => setWholesaleShipOrder(null)} onShipped={() => { setWholesaleShipOrder(null); setFetchKey(k => k + 1) }} />}
      {wholesaleSerializeOrder && <WholesaleSerializeModal order={wholesaleSerializeOrder} onClose={() => setWholesaleSerializeOrder(null)} onSaved={() => { setWholesaleSerializeOrder(null); setFetchKey(k => k + 1) }} />}
      {manualShipOrder && <ManualShipModal order={manualShipOrder} onClose={() => setManualShipOrder(null)} onShipped={() => { setManualShipOrder(null); setFetchKey(k => k + 1) }} />}
      {unserializeOrder && <UnserializeModal order={unserializeOrder} onClose={() => setUnserializeOrder(null)} onUnserialized={() => { setUnserializeOrder(null); setFetchKey(k => k + 1) }} />}
      {bmManualShipOrder && (
        <BmShipModal
          order={bmManualShipOrder}
          onClose={() => setBmManualShipOrder(null)}
          onShipped={() => { setBmManualShipOrder(null); setFetchKey(k => k + 1) }}
        />
      )}
      {showPickList && (
        <PickListModal
          orderIds={Array.from(selectedOrderIds)}
          showLocations={activeTab !== 'pending'}
          onClose={() => setShowPickList(false)}
        />
      )}
      {labelOrder && <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setLabelOrder(null)} />}
      {labelOrder && <LabelPanel order={labelOrder} ssAccount={ssAccount} onClose={() => setLabelOrder(null)} onLabelSaved={() => { setLabelOrder(null); setFetchKey(k => k + 1) }} />}

      {/* Batch history modal */}
      {showBatchHistory && <BatchHistoryModal onClose={() => setShowBatchHistory(false)} />}

      {/* Batch label confirmation modal */}
      {showBatchConfirm && (
        <LabelBatchModal
          orders={orders}
          batchEligible={batchEligible}
          skippedCount={selectedOrderIds.size - batchEligible.length}
          existingBatchId={activeBatchId}
          onClose={() => { setShowBatchConfirm(false); setActiveBatchId(null) }}
          onBatchCreated={(id) => { setActiveBatchId(id) }}
          onBatchComplete={() => { setFetchKey(k => k + 1); setSelectedOrderIds(new Set()); setActiveBatchId(null) }}
        />
      )}

      {/* Error banners */}
      {accountsError    && <div className="flex items-center gap-2 px-6 py-2 bg-red-50 border-b border-red-200 text-red-700 text-xs"><AlertCircle size={13} className="shrink-0" />{accountsError}</div>}
      {syncError        && <div className="flex items-center justify-between gap-2 px-6 py-2 bg-red-50 border-b border-red-200 text-red-700 text-xs"><div className="flex items-center gap-2"><AlertCircle size={13} className="shrink-0" /><span><strong>Sync failed:</strong> {syncError}</span></div><button onClick={() => setSyncError(null)}><X size={13} /></button></div>}
      {fetchError       && <div className="flex items-center justify-between gap-2 px-6 py-2 bg-red-50 border-b border-red-200 text-red-700 text-xs"><div className="flex items-center gap-2"><AlertCircle size={13} className="shrink-0" /><span><strong>Load failed:</strong> {fetchError}</span></div><button onClick={() => setFetchError(null)}><X size={13} /></button></div>}
      {cancelCheckError && <div className="flex items-center justify-between gap-2 px-6 py-2 bg-red-50 border-b border-red-200 text-red-700 text-xs"><div className="flex items-center gap-2"><AlertCircle size={13} className="shrink-0" /><span><strong>Cancellation check failed:</strong> {cancelCheckError}</span></div><button onClick={() => setCancelCheckError(null)}><X size={13} /></button></div>}

      {/* Cancellation results banner */}
      {cancelFlagged !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          cancelFlagged.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-green-50 border-green-200 text-green-800',
        )}>
          <div className="flex items-start gap-2">
            {cancelFlagged.length > 0
              ? <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
              : <CheckCircle2  size={13} className="shrink-0 mt-0.5 text-green-600" />
            }
            {cancelFlagged.length > 0 ? (
              <div>
                <span className="font-semibold">{cancelFlagged.length} buyer cancellation request{cancelFlagged.length !== 1 ? 's' : ''} found</span>
                <span className="text-amber-700"> ({cancelCheckedCount} orders checked) — rows highlighted in amber below</span>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
                  {cancelFlagged.map(o => (
                    <span key={o.id} className="font-mono text-[10px] text-amber-800">
                      {o.olmNumber != null ? `OLM-${o.olmNumber}` : o.amazonOrderId}
                      {o.buyerCancelReason ? ` — ${o.buyerCancelReason}` : ''}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div>
                <span>No buyer cancellation requests found ({cancelCheckedCount} orders checked)</span>
                {cancelDebug && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-[10px] text-green-600 underline">Debug: API response shape</summary>
                    <pre className="mt-1 text-[10px] bg-white/60 rounded p-1.5 whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
                      {JSON.stringify(cancelDebug, null, 2)}
                    </pre>
                  </details>
                )}
              </div>
            )}
          </div>
          <button onClick={() => { setCancelFlagged(null); setCancelCheckedCount(null); setCancelDebug(null) }} className="shrink-0 mt-0.5">
            <X size={13} />
          </button>
        </div>
      )}

      {/* Apply preset result banner */}
      {applyPresetResult !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          applyPresetResult.errors.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-green-50 border-green-200 text-green-800',
        )}>
          <div className="flex items-start gap-2">
            {applyPresetResult.errors.length === 0
              ? <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-green-600" />
              : <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            }
            <div>
              <span className="font-semibold">
                {applyPresetResult.applied} of {applyPresetResult.total} order{applyPresetResult.total !== 1 ? 's' : ''} rated successfully
              </span>
              {applyPresetResult.errors.length > 0 && (
                <div className="mt-1 space-y-0.5">
                  {applyPresetResult.errors.map((e, i) => (
                    <p key={i} className="text-[10px] font-mono text-amber-800">
                      {e.amazonOrderId || e.orderId}: {e.error}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button onClick={() => setApplyPresetResult(null)} className="shrink-0 mt-0.5"><X size={13} /></button>
        </div>
      )}

      {/* Apply package preset result banner */}
      {applyPkgResult !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          applyPkgResult.errors.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800',
        )}>
          <div className="flex items-start gap-2">
            {applyPkgResult.errors.length === 0
              ? <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-emerald-600" />
              : <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            }
            <div>
              <span className="font-semibold">
                Rate Shop: {applyPkgResult.applied} of {applyPkgResult.total} order{applyPkgResult.total !== 1 ? 's' : ''} rated (cheapest Amazon Buy Shipping)
              </span>
              {applyPkgResult.errors.length > 0 && (
                <div className="mt-1 space-y-0.5">
                  {applyPkgResult.errors.map((e, i) => (
                    <p key={i} className="text-[10px] font-mono text-amber-800">
                      {e.amazonOrderId || e.orderId}: {e.error}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button onClick={() => setApplyPkgResult(null)} className="shrink-0 mt-0.5"><X size={13} /></button>
        </div>
      )}

      {/* Apply default package presets result banner */}
      {applyDefaultResult !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          applyDefaultResult.errors.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-teal-50 border-teal-200 text-teal-800',
        )}>
          <div className="flex items-start gap-2">
            {applyDefaultResult.errors.length === 0
              ? <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-teal-600" />
              : <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            }
            <div>
              <span className="font-semibold">
                Default Presets: {applyDefaultResult.applied} of {applyDefaultResult.total} order{applyDefaultResult.total !== 1 ? 's' : ''} assigned
                {applyDefaultResult.skipped > 0 && ` (${applyDefaultResult.skipped} skipped)`}
              </span>
              {applyDefaultResult.errors.length > 0 && (
                <div className="mt-1 space-y-0.5">
                  {applyDefaultResult.errors.map((e, i) => (
                    <p key={i} className="text-[10px] font-mono text-amber-800">
                      {e.amazonOrderId || e.orderId}: {e.error}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button onClick={() => setApplyDefaultResult(null)} className="shrink-0 mt-0.5"><X size={13} /></button>
        </div>
      )}

      {/* Rate shop applied presets result banner */}
      {rateShopAppliedResult !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          rateShopAppliedResult.errors.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-green-50 border-green-200 text-green-800',
        )}>
          <div className="flex items-start gap-2">
            {rateShopAppliedResult.errors.length === 0
              ? <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-green-600" />
              : <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            }
            <div>
              <span className="font-semibold">
                Rate Shop: {rateShopAppliedResult.applied} of {rateShopAppliedResult.total} order{rateShopAppliedResult.total !== 1 ? 's' : ''} rated
                {rateShopAppliedResult.skipped > 0 && ` (${rateShopAppliedResult.skipped} skipped — no preset)`}
              </span>
              {rateShopAppliedResult.errors.length > 0 && (
                <div className="mt-1 space-y-0.5">
                  {rateShopAppliedResult.errors.map((e, i) => (
                    <p key={i} className="text-[10px] font-mono text-amber-800">
                      {e.amazonOrderId || e.orderId}: {e.error}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button onClick={() => setRateShopAppliedResult(null)} className="shrink-0 mt-0.5"><X size={13} /></button>
        </div>
      )}

      {/* Bulk cancel result banner */}
      {bulkCancelResult !== null && (
        <div className={clsx(
          'flex items-start justify-between gap-3 px-6 py-2 border-b text-xs',
          bulkCancelResult.errors.length > 0
            ? 'bg-amber-50 border-amber-300 text-amber-900'
            : 'bg-green-50 border-green-200 text-green-800',
        )}>
          <div className="flex items-start gap-2">
            {bulkCancelResult.errors.length === 0
              ? <CheckCircle2 size={13} className="shrink-0 mt-0.5 text-green-600" />
              : <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600" />
            }
            <div>
              <span className="font-semibold">
                {bulkCancelResult.cancelled} of {bulkCancelResult.total} order{bulkCancelResult.total !== 1 ? 's' : ''} cancelled
              </span>
              {bulkCancelResult.errors.length > 0 && (
                <div className="mt-1 space-y-0.5">
                  {bulkCancelResult.errors.map((e, i) => (
                    <p key={i} className="text-[10px] font-mono text-amber-800">{e}</p>
                  ))}
                </div>
              )}
            </div>
          </div>
          <button onClick={() => setBulkCancelResult(null)} className="shrink-0 mt-0.5"><X size={13} /></button>
        </div>
      )}

      {/* Due-out counter */}
      {dueCount > 0 && (
        <div className="mx-6 mb-2 flex items-center gap-2 rounded-2xl border border-red-100 bg-red-50 px-4 py-2">
          <AlertCircle size={14} className="text-red-600 shrink-0" />
          <span className="text-sm font-semibold text-red-700">
            {dueCount} Order{dueCount !== 1 ? 's' : ''} Due Out By Today
          </span>
        </div>
      )}

      {/* ── Pipeline tabs ──────────────────────────────────────────────────── */}
      <div className="px-6 pb-2 shrink-0">
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-white border border-slate-200/80 shadow-sm p-1.5">
          {(Object.keys(TAB_LABELS) as ActiveTab[]).map(tab => {
            const count =
              tab === 'pending'   ? tabCounts?.pending :
              tab === 'unshipped' ? tabCounts?.unshipped :
              tab === 'awaiting'  ? tabCounts?.awaiting :
              tab === 'batches'   ? (activeBatchCount || undefined) : undefined
            const batchActive = tab === 'batches' && activeBatchCount > 0
            return (
              <button key={tab} onClick={() => setActiveTab(tab)}
                className={clsx('flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors whitespace-nowrap',
                  activeTab === tab ? 'bg-amazon-blue text-white shadow-sm' : 'text-gray-500 hover:text-gray-800 hover:bg-slate-50')}>
                {batchActive && <RefreshCcw size={11} className={clsx('animate-spin shrink-0', activeTab === tab ? 'text-white' : 'text-indigo-500')} />}
                {TAB_LABELS[tab]}
                {count !== undefined && count > 0 && (
                  <span className={clsx('rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                    batchActive ? (activeTab === tab ? 'bg-white/20 text-white' : 'bg-indigo-500 text-white')
                    : activeTab === tab ? 'bg-white/20 text-white' : 'bg-slate-100 text-gray-600')}>
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* ── Find, filter, and primary actions ──────────────────────────────── */}
      <div className="px-6 pb-2 shrink-0">
        <div className="rounded-2xl bg-white border border-slate-200/80 shadow-sm p-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
              <input type="text" placeholder="Order ID, SKU, or tracking…" value={search} onChange={e => setSearch(e.target.value)}
                className="h-10 w-full pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue/30 focus:border-amazon-blue focus:bg-white" />
            </div>

            {activeTab === 'awaiting' && (
              <div className="relative">
                <ScanLine size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-purple-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Scan serial to ship…"
                  value={scanInput}
                  onChange={e => setScanInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleScanSerial(scanInput) }}
                  disabled={scanLoading || !selectedAccountId}
                  className="h-10 pl-9 pr-3 rounded-xl border border-purple-200 bg-purple-50 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-purple-400/40 w-56 placeholder:text-purple-300 disabled:opacity-50"
                />
                {scanLoading && <RefreshCcw size={12} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-purple-400" />}
              </div>
            )}

            <div className="flex-1" />

            {syncing && <span className="text-[11px] text-gray-400 flex items-center gap-1"><RefreshCcw size={11} className="animate-spin" />Syncing…</span>}

            <div className="flex items-center rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
              <select
                value={syncSource}
                onChange={e => setSyncSource(e.target.value as 'all' | 'amazon' | 'backmarket')}
                disabled={syncing}
                className="h-10 px-3 text-xs bg-transparent focus:outline-none"
              >
                <option value="all">All sources</option>
                <option value="amazon">Amazon</option>
                <option value="backmarket">Back Market</option>
              </select>
              <button onClick={startSync} disabled={syncing || !selectedAccountId}
                className={clsx('flex items-center gap-1.5 h-10 px-4 text-xs font-semibold transition-colors',
                  syncing || !selectedAccountId ? 'bg-slate-200 text-gray-400 cursor-not-allowed' : 'bg-amazon-blue text-white hover:bg-blue-700')}>
                <Package size={13} />{syncing ? 'Syncing…' : 'Sync'}
              </button>
            </div>

            <div className="relative">
              <button onClick={() => setNoriOpen(o => !o)} aria-expanded={noriOpen} title="Nori actions"
                className="flex items-center gap-1.5 h-10 px-3 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-gray-700 hover:border-emerald-400 hover:text-emerald-700 transition-colors">
                <Leaf size={13} /> Nori <ChevronDown size={12} className={clsx('transition-transform', noriOpen && 'rotate-180')} />
              </button>
              {noriOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setNoriOpen(false)} />
                  <div className="absolute right-0 mt-2 z-40 w-[380px] max-h-[70vh] overflow-auto rounded-2xl bg-white border border-gray-200 shadow-xl p-3">
                    <NoriControlPanel />
                  </div>
                </>
              )}
            </div>

            <div className="relative">
              <button onClick={() => setToolsOpen(o => !o)} aria-expanded={toolsOpen} title="Sync, ShipStation, and carrier tools"
                className="flex items-center gap-1.5 h-10 px-3 rounded-xl text-xs font-medium bg-white border border-slate-200 text-gray-600 hover:border-slate-300 hover:text-gray-800 transition-colors">
                <MoreHorizontal size={14} /> Tools <ChevronDown size={12} className={clsx('transition-transform', toolsOpen && 'rotate-180')} />
              </button>
              {toolsOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setToolsOpen(false)} />
                  <div className="absolute right-0 mt-2 z-40 w-[340px] rounded-2xl bg-white border border-gray-200 shadow-xl p-3 space-y-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-400 px-1">Data &amp; shipping tools</p>
                    <button onClick={checkCancellations} disabled={checkingCancels || !selectedAccountId}
                      title={!selectedAccountId ? 'Select an Amazon account first' : 'Check unshipped Amazon orders for buyer cancellation requests'}
                      className={clsx('w-full flex items-center gap-2 h-10 px-3 rounded-xl text-xs font-semibold transition-colors',
                        checkingCancels || !selectedAccountId
                          ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                          : cancelFlagged && cancelFlagged.length > 0
                            ? 'bg-amber-500 text-white hover:bg-amber-600'
                            : 'bg-amber-50 border border-amber-200 text-amber-800 hover:bg-amber-100')}>
                      {checkingCancels
                        ? <><RefreshCcw size={13} className="animate-spin" /> {cancelProgress ?? 'Checking…'}</>
                        : <><AlertTriangle size={13} /> Check Cancels{cancelFlagged && cancelFlagged.length > 0 ? ` (${cancelFlagged.length})` : ''}</>
                      }
                    </button>
                    <button onClick={checkShipStationSync} disabled={ssEnriching || !selectedAccountId || !ssAccount}
                      className={clsx('w-full flex items-center gap-2 h-10 px-3 rounded-xl text-xs font-medium transition-colors',
                        ssEnriching || !selectedAccountId || !ssAccount
                          ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                          : ssEnrichResult && ssEnrichResult.enriched > 0
                            ? 'bg-blue-500 text-white hover:bg-blue-600'
                            : 'bg-white border border-slate-200 text-gray-700 hover:border-blue-400 hover:text-blue-700')}
                      title={selectedOrderIds.size > 0 ? `Sync ${selectedOrderIds.size} selected orders` : 'Sync all orders needing SS data'}>
                      {ssEnriching
                        ? <><RefreshCcw size={13} className="animate-spin" /> {ssProgress || 'SS…'}</>
                        : <><Link2 size={13} /> SS Sync{selectedOrderIds.size > 0 ? ` (${selectedOrderIds.size})` : ssEnrichResult ? ` (${ssEnrichResult.enriched})` : ''}</>
                      }
                    </button>
                    <button onClick={refreshShipStation} disabled={refreshingSS || !ssAccount}
                      title={!ssAccount ? 'Connect a ShipStation account first' : 'Refresh all ShipStation stores (pull new orders into ShipStation)'}
                      className={clsx('w-full flex items-center gap-2 h-10 px-3 rounded-xl text-xs font-medium transition-colors',
                        refreshingSS || !ssAccount
                          ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                          : 'bg-white border border-slate-200 text-gray-700 hover:border-blue-400 hover:text-blue-700')}>
                      {refreshingSS
                        ? <><Loader2 size={13} className="animate-spin" /> Refreshing…</>
                        : <><RefreshCcw size={13} /> Refresh ShipStation</>}
                    </button>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => {
                          const next = !autoRefreshSS
                          setAutoRefreshSS(next)
                          try { localStorage.setItem('ssAutoRefresh', next ? '1' : '0') } catch { /* */ }
                        }}
                        disabled={!ssAccount}
                        role="switch"
                        aria-checked={autoRefreshSS}
                        title={!ssAccount ? 'Connect a ShipStation account first' : 'Toggle automatic ShipStation refresh'}
                        className={clsx('flex-1 flex items-center justify-center gap-1.5 h-10 px-3 rounded-xl border text-xs font-medium transition-colors',
                          !ssAccount ? 'opacity-50 cursor-not-allowed border-gray-300 bg-white text-gray-400'
                            : autoRefreshSS ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
                              : 'border-slate-200 bg-white text-gray-600 hover:border-blue-400 hover:text-blue-700')}>
                        <span className={clsx('inline-block h-2 w-2 rounded-full', autoRefreshSS ? 'bg-white' : 'bg-gray-400')} />
                        Auto {autoRefreshSS ? 'On' : 'Off'}
                      </button>
                      <select value={autoRefreshMin} disabled={!ssAccount || !autoRefreshSS}
                        onChange={e => { const v = Number(e.target.value); setAutoRefreshMin(v); try { localStorage.setItem('ssAutoRefreshMin', String(v)) } catch { /* */ } }}
                        title="Auto-refresh interval"
                        className="h-10 px-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-gray-700 outline-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-50">
                        {[5, 10, 15, 30, 60].map(m => <option key={m} value={m}>every {m}m</option>)}
                      </select>
                    </div>
                    {autoProcessOn && (
                      <p className="flex items-start gap-1 text-[11px] leading-snug text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1.5"
                        title="Auto Process refreshes ShipStation every 15 minutes itself. Your auto-refresh setting is kept and resumes when Auto Process turns off (manually or at midnight ET).">
                        <Zap size={11} className="mt-0.5 shrink-0 fill-amber-300" />
                        <span>Auto refresh overridden by Auto Process{autoRefreshSS ? ` (saved: every ${autoRefreshMin}m — resumes when it turns off)` : ''}</span>
                      </p>
                    )}
                    {lastSSRefresh && (
                      <p className="text-[11px] text-gray-400 px-1" title={`Last ShipStation refresh: ${new Date(lastSSRefresh).toLocaleString()}`}>
                        Last refreshed {new Date(lastSSRefresh).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      </p>
                    )}
                    {syncing && (
                      <button onClick={resetSync} title="Reset stuck sync job"
                        className="w-full flex items-center gap-2 h-10 px-3 rounded-xl text-xs font-medium bg-white border border-red-200 text-red-600 hover:bg-red-50">
                        <XCircle size={13} /> Reset stuck sync
                      </button>
                    )}
                    <a href="https://sellercentral.amazon.com/carrier-preferences/main" target="_blank" rel="noopener noreferrer"
                      className="w-full flex items-center gap-2 h-10 px-3 rounded-xl border border-slate-200 text-xs font-medium text-gray-600 hover:border-amazon-blue hover:text-amazon-blue transition-colors">
                      <ExternalLink size={13} /> Manage Amazon Carrier Accounts
                    </a>
                    {ssAccount ? (
                      <div className="flex items-center gap-2 px-1">
                        <span className="flex items-center gap-1.5 text-xs text-green-700 bg-green-50 border border-green-200 px-2.5 py-1.5 rounded-full">
                          <CheckCircle2 size={12} /> {ssAccount.name}
                        </span>
                        <a href="/shipstation" title="ShipStation Settings" className="p-2 text-gray-400 hover:text-amazon-blue rounded-xl hover:bg-slate-50"><Settings size={14} /></a>
                      </div>
                    ) : (
                      <button onClick={() => { setShowConnectSS(true); setToolsOpen(false) }} className="w-full flex items-center gap-2 h-10 px-3 rounded-xl border border-dashed border-slate-300 text-xs text-gray-600 hover:border-amazon-blue hover:text-amazon-blue transition-colors">
                        <Link2 size={13} /> Connect ShipStation
                      </button>
                    )}
                    <button
                      onClick={() => { setShowBatchHistory(true); setToolsOpen(false) }}
                      className="w-full flex items-center gap-2 h-10 px-3 rounded-xl border border-slate-200 text-xs text-gray-600 hover:border-indigo-400 hover:text-indigo-700 transition-colors"
                      title="View label batch history"
                    >
                      <History size={13} /> Batch history
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Channel — single-select */}
            {(() => {
              const CHANNELS = [
                { key: 'all', label: 'All' },
                { key: 'amazon', label: 'Amazon' },
                { key: 'backmarket', label: 'Back Market' },
                { key: 'ebay', label: 'eBay' },
                { key: 'wholesale', label: 'Wholesale' },
                { key: 'accessorial', label: 'Accessorial' },
              ] as const
              const cur = CHANNELS.find(c => c.key === filterChannel) ?? CHANNELS[0]
              return (
                <FilterDropdown label={`Channel: ${cur.label}`} active={filterChannel !== 'all'}>
                  {CHANNELS.map(c => (
                    <button key={c.key} type="button" onClick={() => setFilterChannel(c.key)}
                      className={clsx('w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left hover:bg-gray-50 dark:hover:bg-gray-800',
                        filterChannel === c.key ? 'text-amazon-blue font-semibold' : 'text-gray-700 dark:text-gray-200')}>
                      <span className={clsx('w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0', filterChannel === c.key ? 'border-amazon-blue' : 'border-gray-300')}>
                        {filterChannel === c.key && <span className="w-1.5 h-1.5 rounded-full bg-amazon-blue" />}
                      </span>
                      {c.label}
                    </button>
                  ))}
                </FilterDropdown>
              )
            })()}

            {/* Attributes — multi-select toggles */}
            {(() => {
              const tabOk = activeTab === 'pending' || activeTab === 'unshipped' || activeTab === 'awaiting'
              const count = [filterPrime, filterMultiQty, tabOk && filterDueToday, tabOk && filterAutoSkipped].filter(Boolean).length
              const rowCls = 'flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800 text-gray-700 dark:text-gray-200'
              const box = 'rounded border-gray-300 text-amazon-blue focus:ring-amazon-blue'
              return (
                <FilterDropdown label="Filters" active={count > 0} badge={count || undefined}>
                  <label className={rowCls}>
                    <input type="checkbox" checked={filterPrime} onChange={e => setFilterPrime(e.target.checked)} className={box} />
                    <span className="italic font-black tracking-wider text-[10px] text-[#00A8E0]">prime</span>
                  </label>
                  <label className={rowCls} title="Orders with more than one unit across all line items">
                    <input type="checkbox" checked={filterMultiQty} onChange={e => setFilterMultiQty(e.target.checked)} className={box} />
                    <Layers size={12} /> <span>Multi-Qty</span>
                  </label>
                  {tabOk && (
                    <label className={rowCls} title="Ship-by date is today or overdue">
                      <input type="checkbox" checked={filterDueToday} onChange={e => setFilterDueToday(e.target.checked)} className={box} />
                      <Clock size={12} /> <span>Ship By Today</span>
                    </label>
                  )}
                  {tabOk && (
                    <label className={rowCls} title="Orders Auto Process skipped (flagged as requiring manual processing)">
                      <input type="checkbox" checked={filterAutoSkipped} onChange={e => setFilterAutoSkipped(e.target.checked)} className={box} />
                      <AlertTriangle size={12} /> <span>Auto Process Skipped</span>
                    </label>
                  )}
                </FilterDropdown>
              )
            })()}

            {(activeTab === 'pending' || activeTab === 'unshipped') && (
              <select value={filterPkgPreset} onChange={e => setFilterPkgPreset(e.target.value as 'all' | 'assigned' | 'unassigned')}
                className="h-8 rounded-full border border-slate-200 px-3 text-[11px] bg-slate-50 focus:outline-none focus:ring-2 focus:ring-amazon-blue/20">
                <option value="all">All package presets</option>
                <option value="assigned">Has package preset</option>
                <option value="unassigned">No package preset</option>
              </select>
            )}
          </div>
        </div>
      </div>

      {/* ── Shipping / rate-shop tools ─────────────────────────────────────── */}
      {(activeTab === 'pending' || activeTab === 'unshipped') && (
        <div className="px-6 pb-2 shrink-0">
          <div className="rounded-2xl bg-white border border-slate-200/80 shadow-sm p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mr-1">Rate shop</span>
            <button onClick={applyDefaultPackagePresets}
              disabled={applyingDefaultPresets || selectedOrderIds.size === 0 || !selectedAccountId}
              title="Auto-apply default package presets from product SKU mappings"
              className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                applyingDefaultPresets || selectedOrderIds.size === 0 || !selectedAccountId
                  ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                  : 'bg-teal-600 text-white hover:bg-teal-700')}>
              {applyingDefaultPresets
                ? <><RefreshCcw size={12} className="animate-spin" /> {defaultPresetApplyingIds.size > 0 ? `${defaultPresetApplyingIds.size} left` : 'Applying…'}</>
                : <><Package size={12} /> Apply Defaults{selectedOrderIds.size > 0 ? ` (${selectedOrderIds.size})` : ''}</>
              }
            </button>
            <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer px-1">
              <input type="checkbox" checked={fedexDirectOnly} onChange={e => setFedexDirectOnly(e.target.checked)}
                className="rounded border-gray-300 text-amber-600 focus:ring-amber-500" />
              FedEx Direct only
            </label>
            <select value={bulkCarrier} onChange={e => setBulkCarrier(e.target.value as 'all' | 'ups' | 'fedex')}
              title="Restrict Amazon Buy Shipping to a single carrier (for days only one carrier picks up)"
              className="h-9 rounded-xl border border-slate-200 px-2.5 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-amber-400/30">
              <option value="all">All carriers</option>
              <option value="ups">UPS only</option>
              <option value="fedex">FedEx only</option>
            </select>
            <button onClick={rateShopAppliedPresets}
              disabled={rateShoppingApplied || selectedOrderIds.size === 0 || !selectedAccountId}
              title="Rate shop using each order's applied package preset"
              className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors',
                rateShoppingApplied || selectedOrderIds.size === 0 || !selectedAccountId
                  ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                  : 'bg-amber-600 text-white hover:bg-amber-700')}>
              {rateShoppingApplied
                ? <><RefreshCcw size={12} className="animate-spin" /> {rateShopAppliedIds.size > 0 ? `${rateShopAppliedIds.size} left` : 'Rating…'}</>
                : <><Truck size={12} /> Rate Shop{selectedOrderIds.size > 0 ? ` (${selectedOrderIds.size})` : ''}</>
              }
            </button>
            <button onClick={() => setShowPackagePresetModal(true)} title="Manage package presets"
              className="h-9 w-9 flex items-center justify-center rounded-xl border border-slate-200 text-gray-400 hover:border-teal-500 hover:text-teal-600 transition-colors">
              <Settings size={13} />
            </button>
            {(isAdmin || autoProcessOn || autoProcessActivity?.active) && (
              // Auto Process button with the robot's live status directly under it.
              <div className="flex flex-col items-start gap-1 min-w-0">
                {isAdmin && (
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => setShowAutoProcessModal(true)}
                      title={autoProcessOn ? 'Auto Process is ON (turns off at midnight ET) — settings' : 'Auto Process settings (currently OFF)'}
                      className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors border',
                        autoProcessOn
                          ? 'border-amber-500 bg-amber-500 text-white hover:bg-amber-600'
                          : 'border-slate-200 bg-white text-gray-600 hover:border-amber-400 hover:text-amber-700')}>
                      <Zap size={12} className={autoProcessOn ? 'fill-white' : ''} /> Auto Process {autoProcessOn ? 'ON' : 'OFF'}
                    </button>
                    {autoProcessOn && (
                      <button onClick={handleRunAutoProcessNow}
                        disabled={runningAutoNow || !!autoProcessActivity?.active}
                        title="Run an Auto Process cycle now instead of waiting for the countdown"
                        className="flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold whitespace-nowrap border border-amber-500 text-amber-700 bg-amber-50 hover:bg-amber-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                        {runningAutoNow || autoProcessActivity?.active
                          ? <><Loader2 size={12} className="animate-spin" /> Running…</>
                          : <><Zap size={12} /> Run Now</>}
                      </button>
                    )}
                  </div>
                )}
                <AutoProcessActivityStatus activity={autoProcessActivity} variant="compact" />
              </div>
            )}
            <button
              onClick={applyBmRules}
              disabled={applyingBmRules || selectedOrderIds.size === 0 || !selectedAllBackmarket}
              title={selectedOrderIds.size > 0 && !selectedAllBackmarket
                ? 'Select only Back Market orders to apply BM shipping rules'
                : 'Apply Back Market shipping rulesets (if/then) to the selected BM orders'}
              className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                applyingBmRules || selectedOrderIds.size === 0 || !selectedAllBackmarket ? 'bg-slate-100 text-gray-400 cursor-not-allowed' : 'bg-fuchsia-600 text-white hover:bg-fuchsia-700')}>
              {applyingBmRules
                ? <><RefreshCcw size={12} className="animate-spin" /> {rateShopAppliedIds.size > 0 ? `${rateShopAppliedIds.size} left` : 'Rating…'}</>
                : <><Truck size={12} /> Apply BM Rules{selectedOrderIds.size > 0 ? ` (${selectedOrderIds.size})` : ''}</>}
            </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mr-1">Presets</span>
            {packagePresets.length > 0 && (
              <select value={selectedPackagePresetId} onChange={e => setSelectedPackagePresetId(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 px-2.5 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 max-w-[150px]">
                <option value="">Package preset</option>
                {packagePresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            <button onClick={applyPackagePreset}
              disabled={applyingPackagePreset || selectedOrderIds.size === 0 || !selectedPackagePresetId || !selectedAccountId}
              className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                applyingPackagePreset || selectedOrderIds.size === 0 || !selectedPackagePresetId || !selectedAccountId
                  ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700')}>
              {applyingPackagePreset
                ? <><RefreshCcw size={12} className="animate-spin" /> {pkgRatingOrderIds.size > 0 ? `${pkgRatingOrderIds.size} left` : 'Pricing…'}</>
                : <><Truck size={12} /> Manual Rate Shop</>
              }
            </button>

            <div className="hidden xl:block w-px h-7 bg-slate-200 mx-1" />

            {presets.length > 0 && (
              <select value={selectedPresetId} onChange={e => setSelectedPresetId(e.target.value)}
                className="h-9 rounded-xl border border-slate-200 px-2.5 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-400/30 max-w-[150px]">
                <option value="">Shipping preset</option>
                {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
            <input type="date" value={presetShipDate} onChange={e => setPresetShipDate(e.target.value)}
              min={new Date().toISOString().slice(0, 10)}
              className="h-9 rounded-xl border border-slate-200 px-2.5 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-indigo-400/30"
              title="Ship date" />
            <button onClick={applyPreset}
              disabled={applyingPreset || selectedOrderIds.size === 0 || !selectedPresetId || !selectedAccountId}
              className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                applyingPreset || selectedOrderIds.size === 0 || !selectedPresetId || !selectedAccountId
                  ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                  : 'bg-indigo-600 text-white hover:bg-indigo-700')}>
              {applyingPreset
                ? <><RefreshCcw size={12} className="animate-spin" /> {ratingOrderIds.size > 0 ? `${ratingOrderIds.size} left` : 'Rating…'}</>
                : <><Truck size={12} /> Apply Preset</>
              }
            </button>
            <button onClick={() => setShowPresetModal(true)} title="Manage shipping presets"
              className="h-9 w-9 flex items-center justify-center rounded-xl border border-slate-200 text-gray-400 hover:border-indigo-400 hover:text-indigo-600 transition-colors">
              <Settings size={13} />
            </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Bulk actions: only when orders are selected ────────────────────── */}
      {selectedOrderIds.size > 0 && (
        <div className="px-6 pb-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-indigo-100 bg-indigo-50/80 px-3 py-2.5">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700 mr-1 select-none">
              <CheckCircle2 size={13} /> {selectedOrderIds.size} selected
            </span>
            {activeTab === 'pending' && (
              <button
                onClick={handleBulkProcess}
                disabled={bulkProcessing}
                className={clsx(
                  'flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors',
                  bulkProcessing
                    ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                    : 'bg-amazon-blue text-white hover:bg-blue-700',
                )}
              >
                {bulkProcessing
                  ? <><RefreshCcw size={12} className="animate-spin" /> Loading…</>
                  : <><ClipboardCheck size={12} /> Process ({selectedOrderIds.size})</>
                }
              </button>
            )}
            {activeTab === 'unshipped' && (
              <button
                onClick={() => setShowBatchConfirm(true)}
                disabled={applyingPreset || applyingPackagePreset || batchEligible.length !== selectedOrderIds.size}
                title={batchEligible.length !== selectedOrderIds.size ? `${selectedOrderIds.size - batchEligible.length} selected order(s) need a shopped rate first` : undefined}
                className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold whitespace-nowrap transition-colors',
                  applyingPreset || applyingPackagePreset || batchEligible.length !== selectedOrderIds.size
                    ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                    : 'bg-indigo-600 text-white hover:bg-indigo-700')}
              >
                <Tag size={12} /> Label Batch ({batchEligible.length}/{selectedOrderIds.size})
              </button>
            )}
            <button onClick={() => setShowPickList(true)}
              className="flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-200 bg-white text-xs text-gray-600 hover:border-green-500 hover:text-green-700 whitespace-nowrap transition-colors">
              <FileText size={12} /> Pick List ({selectedOrderIds.size})
            </button>
            {(activeTab === 'pending' || activeTab === 'unshipped') && (
              <button
                onClick={requestPleaseSerialize}
                disabled={requestingSerialize}
                title="Flag the selected orders so the warehouse knows to serialize them"
                className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                  requestingSerialize
                    ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                    : 'bg-violet-600 text-white hover:bg-violet-700')}
              >
                {requestingSerialize
                  ? <><RefreshCcw size={12} className="animate-spin" /> Marking…</>
                  : <><ScanLine size={12} /> Please Serialize ({selectedOrderIds.size})</>}
              </button>
            )}
            {(activeTab === 'pending' || activeTab === 'unshipped') && (
              <button
                onClick={requestWeightDims}
                disabled={requestingWeightDims}
                title="Flag the selected orders so the warehouse can enter weight & dimensions"
                className={clsx('flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors',
                  requestingWeightDims
                    ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                    : 'bg-yellow-400 text-yellow-950 hover:bg-yellow-500')}
              >
                {requestingWeightDims
                  ? <><RefreshCcw size={12} className="animate-spin" /> Requesting…</>
                  : <><Scale size={12} /> Request Weight &amp; Dims ({selectedOrderIds.size})</>}
              </button>
            )}
            {(activeTab === 'pending' || activeTab === 'unshipped') && (
              <button
                onClick={handleBulkCancel}
                disabled={bulkCancelling}
                className={clsx(
                  'flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ml-auto',
                  bulkCancelling
                    ? 'bg-slate-100 text-gray-400 cursor-not-allowed'
                    : 'bg-white border border-red-200 text-red-600 hover:bg-red-50',
                )}
              >
                {bulkCancelling
                  ? <><RefreshCcw size={12} className="animate-spin" /> Cancelling…</>
                  : <><XCircle size={12} /> Cancel ({selectedOrderIds.size})</>
                }
              </button>
            )}
          </div>
        </div>
      )}

      {/* Last sync info */}
      {(lastSyncInfo.amazon || lastSyncInfo.backmarket) && (
        <div className="mx-6 mb-3 flex items-center gap-4 rounded-2xl border border-slate-200/80 bg-white px-4 py-2 text-[11px] text-gray-500 shadow-sm">
          <Clock size={11} className="text-gray-400 shrink-0" />
          {lastSyncInfo.amazon && (
            <span>
              Amazon: <span className="font-medium text-gray-700">{new Date(lastSyncInfo.amazon.completedAt).toLocaleString()}</span>
              {' '}<span className={lastSyncInfo.amazon.trigger === 'cron' ? 'text-blue-600' : 'text-amber-600'}>({lastSyncInfo.amazon.trigger === 'cron' ? 'Auto' : 'Manual'})</span>
              {' '}<span className="text-gray-400">({lastSyncInfo.amazon.totalSynced} synced)</span>
            </span>
          )}
          {lastSyncInfo.backmarket && (
            <span>
              Back Market: <span className="font-medium text-gray-700">{new Date(lastSyncInfo.backmarket.completedAt).toLocaleString()}</span>
              {' '}<span className={lastSyncInfo.backmarket.trigger === 'cron' ? 'text-blue-600' : 'text-amber-600'}>({lastSyncInfo.backmarket.trigger === 'cron' ? 'Auto' : 'Manual'})</span>
              {' '}<span className="text-gray-400">({lastSyncInfo.backmarket.totalSynced} synced)</span>
            </span>
          )}
        </div>
      )}

      {/* Label batch status — when modal is closed but batch is still active, show mini indicator */}
      {activeBatchId && !showBatchConfirm && (
        <div className="mx-6 mb-3 flex items-center gap-2 rounded-2xl bg-indigo-50 border border-indigo-200 px-4 py-2.5 text-xs text-indigo-800 cursor-pointer hover:bg-indigo-100 transition-colors"
          onClick={() => setShowBatchConfirm(true)}>
          <RefreshCcw size={12} className="animate-spin shrink-0 text-indigo-500" />
          <span>Label batch in progress — <span className="font-semibold underline">click to view</span></span>
          <button onClick={(e) => { e.stopPropagation(); setActiveBatchId(null); setFetchKey(k => k + 1); setSelectedOrderIds(new Set()) }} className="ml-auto text-indigo-400 hover:text-indigo-700"><X size={13} /></button>
        </div>
      )}

      {voidSuccessMsg && (
        <div className="mx-6 mb-3 flex items-center gap-2 rounded-2xl bg-green-50 border border-green-200 px-4 py-2.5 text-xs text-green-800">
          <CheckCircle2 size={14} className="shrink-0 text-green-600" />
          <span className="flex-1">{voidSuccessMsg}</span>
          <button onClick={() => setVoidSuccessMsg(null)} className="text-green-600 hover:text-green-800"><X size={13} /></button>
        </div>
      )}

      {scanError && (
        <div className="mx-6 mb-3 flex items-center gap-2 rounded-2xl bg-purple-50 border border-purple-200 px-4 py-2.5 text-xs text-purple-800">
          <AlertCircle size={14} className="shrink-0 text-purple-600" />
          <span className="flex-1">{scanError}</span>
          <button onClick={() => setScanError(null)} className="text-purple-600 hover:text-purple-800"><X size={13} /></button>
        </div>
      )}

      {/* Sync progress bar */}
      {showSyncBar && (
        <div className="px-4 py-2 border-b border-gray-200 bg-gray-50 space-y-1.5">
          {/* Amazon bar */}
          {syncStatus && <SyncProgressRow label="Amazon" job={syncStatus} color="blue" />}
          {/* BackMarket bar */}
          {bmSyncStatus && <SyncProgressRow label="BM" job={bmSyncStatus} color="teal" />}
          {/* SS enrichment bar */}
          {ssEnriching && (
            <SyncProgressRow label="SS" job={null} color="purple" indeterminateText={ssProgress || 'Linking ShipStation orders…'} />
          )}
          {!syncing && !ssEnriching && ssEnrichResult && (
            <SyncProgressRow label="SS" job={null} color="purple" completedText={`${ssEnrichResult.enriched} linked, ${ssEnrichResult.addresses} addresses`} />
          )}
          {/* Indeterminate state when nothing reported yet */}
          {syncing && !syncStatus && !bmSyncStatus && (
            <SyncProgressRow label="Sync" job={null} color="blue" indeterminateText="Starting sync…" />
          )}
        </div>
      )}

      {/* Multi-qty alert */}
      {(() => {
        const multiQtyCount = Array.from(selectedOrderIds).filter(id => {
          const o = orders.find(x => x.id === id)
          return o && o.items.some(i => i.quantityOrdered > 1)
        }).length
        return multiQtyCount > 0 ? (
          <div className="flex items-center gap-2 px-4 py-1.5 bg-amber-50 border-b border-amber-200 text-amber-800 text-xs font-medium">
            <AlertTriangle size={12} className="shrink-0" />
            {multiQtyCount} Multi-QTY Order{multiQtyCount !== 1 ? 's' : ''} Selected
          </div>
        ) : null
      })()}

      {/* Shipping Batches — live label-batch progress (not an orders table) */}
      {activeTab === 'batches' && (
        <div className="flex-1 min-h-0 px-6 pb-4 overflow-auto">
          <div className="rounded-2xl border border-slate-200/80 bg-white shadow-sm overflow-hidden">
            <ShippingBatchesView onActiveCount={setActiveBatchCount} />
          </div>
        </div>
      )}

      {/* Table */}
      {activeTab !== 'batches' && (
      <div className="flex-1 min-h-0 px-6 pb-2 flex flex-col">
      <div ref={scrollRef} className={clsx('flex-1 min-h-0 overflow-auto border border-slate-200/80 bg-white shadow-sm dark:bg-gray-900', (pagination.totalPages > 1 || pagination.total > 0) ? 'rounded-t-2xl border-b-0' : 'rounded-2xl', dragging && 'cursor-ns-resize select-none')}>
        <table className="w-full text-xs dark:text-gray-200">
          <thead className="sticky top-0 bg-slate-50/95 backdrop-blur border-b border-slate-200 z-10">
            <tr>
              <th className="px-2 py-2 text-center w-8">
                <input type="checkbox"
                  checked={displayOrders.length > 0 && displayOrders.every(o => selectedOrderIds.has(o.id))}
                  onChange={e => {
                    if (e.target.checked) setSelectedOrderIds(new Set(displayOrders.map(o => o.id)))
                    else setSelectedOrderIds(new Set())
                  }}
                  className="rounded border-gray-500 text-indigo-400 focus:ring-indigo-500"
                />
              </th>
              <th onClick={() => handleSort('olmNumber')}
                className="px-3 py-2 text-left font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                <span className="inline-flex items-center gap-1">Order
                  <span className={clsx('text-[10px]', sortBy === 'olmNumber' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'olmNumber' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                </span>
              </th>
              <th className="px-3 py-2 text-left font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap select-none">
                <span className="inline-flex items-center gap-1.5">
                  <button onClick={() => handleSort('shipToName')} className="inline-flex items-center gap-1 hover:text-slate-700 transition-colors">Customer
                    <span className={clsx('text-[10px]', sortBy === 'shipToName' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'shipToName' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                  </button>
                  <span className="text-gray-600">/</span>
                  <button onClick={() => handleSort('shipToState')} className="inline-flex items-center gap-1 font-normal text-gray-400 hover:text-slate-700 transition-colors">{activeTab === 'shipped' || activeTab === 'awaiting' ? 'Tracking' : 'Ship To'}
                    <span className={clsx('text-[10px]', sortBy === 'shipToState' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'shipToState' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                  </button>
                </span>
              </th>
              <th onClick={() => handleSort('latestShipDate')}
                className="px-3 py-2 text-left font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                <span className="inline-flex items-center gap-1">Dates
                  <span className={clsx('text-[10px]', sortBy === 'latestShipDate' || sortBy === 'purchaseDate' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'latestShipDate' ? (sortDir === 'asc' ? '↑' : '↓') : sortBy === 'purchaseDate' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                </span>
              </th>
              <th onClick={() => handleSort('sku')}
                className="px-3 py-2 text-left font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                <span className="inline-flex items-center gap-1">Item <span className="font-normal text-gray-400">/ Qty</span>
                  <span className={clsx('text-[10px]', sortBy === 'sku' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'sku' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                </span>
              </th>
              <th onClick={() => handleSort('orderTotal')}
                className="px-3 py-2 text-right font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                <span className="inline-flex items-center justify-end gap-1">Total
                  <span className={clsx('text-[10px]', sortBy === 'orderTotal' ? 'text-amazon-orange' : 'text-gray-500')}>{sortBy === 'orderTotal' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                </span>
              </th>
              <th onClick={() => handleSort('workflowStatus')}
                className="px-3 py-2 text-left font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                <span className="inline-flex items-center gap-1">Shipping
                  <span className={clsx('text-[10px]', sortBy === 'workflowStatus' ? 'text-amazon-orange' : 'text-gray-400')}>{sortBy === 'workflowStatus' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                </span>
              </th>
              {showShippedPrintCol ? (
                <th className="px-3 py-2 text-right font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap select-none">
                  <span className="inline-flex items-center justify-end gap-1" title="Actual shipping carrier, method, and cost paid">Paid</span>
                </th>
              ) : (
                <th onClick={() => handleSort('presetRateAmount')}
                  className="px-3 py-2 text-right font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:bg-slate-100 transition-colors">
                  <span className="inline-flex items-center justify-end gap-1">Rate
                    <span className={clsx('text-[10px]', sortBy === 'presetRateAmount' ? 'text-amazon-orange' : 'text-gray-400')}>{sortBy === 'presetRateAmount' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
                  </span>
                </th>
              )}
              {showActionCol && (
                <th className="px-3 py-2 text-center font-semibold text-slate-500 text-[10px] uppercase tracking-wider whitespace-nowrap">
                  {showProcessCol ? 'Actions' : showShipCol ? 'Ship' : showReinstateCol ? 'Reinstate' : showShippedPrintCol ? 'Actions' : 'Verify'}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading && (
              <tr><td colSpan={colSpan} className="px-3 py-10 text-center text-gray-400">
                <RefreshCcw size={14} className="inline-block animate-spin mr-1.5" />Loading orders…
              </td></tr>
            )}
            {!loading && displayOrders.length === 0 && (
              <tr><td colSpan={colSpan} className="px-3 py-12 text-center">
                <p className="text-gray-500 text-xs mb-1">{EMPTY_MESSAGES[activeTab].title}</p>
                <p className="text-gray-400 text-[11px]">{EMPTY_MESSAGES[activeTab].sub}</p>
              </td></tr>
            )}
            {!loading && displayOrders.map((order, rowIdx) => {
              const multi = order.items.length > 1
              const isUnprocessing = unprocessingId === order.id
              const hasCancelRequest = order.isBuyerRequestedCancel
              const isMystery = isMysteryOrder(order)
              // Customer paid for shipping on BackMarket (e.g. expedited) — flag it
              // so processors know to prioritize. shippingPrice is the amount paid.
              const paidShipping = order.orderSource === 'backmarket'
                ? order.items.reduce((s, i) => s + (i.shippingPrice ? parseFloat(i.shippingPrice) : 0), 0)
                : 0
              // Weight & dims request: keep the row highlighted/badged the whole
              // time it's actionable — through Pending, Unshipped (PROCESSING) and
              // Awaiting — and only drop it once the order ships or is cancelled.
              // Yellow while awaiting entry; green once entered.
              const wdProcessed = order.workflowStatus === 'SHIPPED' || order.workflowStatus === 'CANCELLED'
              const wantsWeightDims = !!order.weightDimsRequested && !order.weightDimsEnteredAt && !wdProcessed
              const hasWeightDims = !!order.weightDimsRequested && !!order.weightDimsEnteredAt && !wdProcessed
              // "Please serialize" stays highlighted the whole time the order is
              // unshipped, so the warehouse can't miss it.
              const needsSerialize = !!order.pleaseSerialize
                && order.workflowStatus !== 'SHIPPED' && order.workflowStatus !== 'CANCELLED'
              const isSelected = selectedOrderIds.has(order.id)
              return (
                <tr key={order.id}
                  data-row-idx={rowIdx}
                  onMouseEnter={() => extendRowDrag(rowIdx)}
                  style={rowWatermarkStyle(order.orderSource)}
                  className={clsx(
                  'border-b border-slate-100 dark:border-gray-800 last:border-0 transition-colors align-middle',
                  // Drag-selection highlight: a strong indigo tint + left accent bar
                  // so the growing selection is obvious while sweeping the mouse.
                  isSelected && '!bg-indigo-100/80 dark:!bg-indigo-900/40 shadow-[inset_3px_0_0_0_#6366f1]',
                  isMystery
                    ? 'bg-fuchsia-50 hover:bg-fuchsia-100/70 dark:bg-fuchsia-900/30 dark:hover:bg-fuchsia-900/50 ring-2 ring-inset ring-fuchsia-500'
                    : hasCancelRequest
                    ? 'bg-amber-50 hover:bg-amber-100/60 dark:bg-amber-900/30 dark:hover:bg-amber-900/50'
                    : needsSerialize
                      ? 'bg-violet-100 hover:bg-violet-200/70 dark:bg-violet-900/30 dark:hover:bg-violet-900/50 ring-2 ring-inset ring-violet-500'
                    : wantsWeightDims
                      ? 'bg-yellow-100 hover:bg-yellow-200/70 dark:bg-yellow-900/30 dark:hover:bg-yellow-900/50 ring-1 ring-inset ring-yellow-400'
                    : hasWeightDims
                      ? 'bg-green-50 hover:bg-green-100/60 dark:bg-green-900/20 dark:hover:bg-green-900/40'
                    : (order.orderSource === 'amazon' || order.orderSource === 'backmarket') && order.ssOrderId == null && !order.shipToCity
                      ? 'bg-yellow-50/70 hover:bg-yellow-100/50 dark:bg-yellow-900/20 dark:hover:bg-yellow-900/30'
                      : rowIdx % 2 === 0
                        ? 'bg-white hover:bg-blue-50/60 dark:bg-gray-900 dark:hover:bg-gray-800/70'
                        : 'bg-slate-50/70 hover:bg-blue-50/60 dark:bg-gray-800/50 dark:hover:bg-gray-800/70',
                )}>
                  {/* Checkbox — press & drag over rows to select a range */}
                  <td className="px-2 py-2 text-center w-8 cursor-pointer"
                    onMouseDown={e => startRowDrag(rowIdx, e)}
                    title="Click, or press and drag over rows to select a range">
                    <input type="checkbox"
                      readOnly
                      tabIndex={-1}
                      checked={selectedOrderIds.has(order.id)}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 pointer-events-none"
                    />
                  </td>
                  {/* Order */}
                  <td className="px-3 py-2 whitespace-nowrap">
                    {order.orderSource === 'wholesale' ? (
                      <div className="flex items-center gap-1.5 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-2.5 py-1.5">
                        <MarketplaceChip source="wholesale" />
                        <span className="text-xs font-semibold text-emerald-700">
                          {order.wholesaleOrderNumber ?? order.amazonOrderId}
                        </span>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-2.5 py-1.5">
                        <div className="flex items-center gap-1.5">
                          <button onClick={() => setDetailOrder(order)} className="flex items-center gap-0.5 group shrink-0" title="View order details">
                            {order.olmNumber != null
                              ? <span className="text-[13px] font-semibold text-amazon-blue group-hover:underline leading-tight">OLM-{order.olmNumber}</span>
                              : <span className="text-xs text-gray-400 italic">—</span>
                            }
                            <Eye size={10} className="text-gray-300 group-hover:text-amazon-blue transition-colors" />
                          </button>
                          <MarketplaceChip source={order.orderSource} />
                          {isMystery && (
                            <span title="BackMarket MYSTERY / quality-check order — ships to their audit facility (41 Union Square West). Handle with extra care and ship on time." className="inline-flex items-center gap-0.5 text-[9px] font-bold bg-fuchsia-600 text-white px-1 py-px rounded animate-pulse whitespace-nowrap">
                              <AlertTriangle size={8} /> MYSTERY
                            </span>
                          )}
                          {order.isReplacement && (
                            <span title="BackMarket Replacement order — excluded from profitability" className="inline-flex items-center gap-0.5 text-[9px] font-semibold bg-blue-100 text-blue-800 border border-blue-300 px-1 py-px rounded whitespace-nowrap">
                              <RotateCcw size={8} /> REPL
                            </span>
                          )}
                          {paidShipping > 0 && (
                            <span title={`Customer paid $${paidShipping.toFixed(2)} for shipping (likely expedited) — prioritize`} className="inline-flex items-center gap-0.5 text-[9px] font-bold bg-amber-500 text-white px-1 py-px rounded whitespace-nowrap">
                              <Truck size={8} /> SHIP ${paidShipping.toFixed(2)}
                            </span>
                          )}
                          {order.isPrime && <PrimeBadge />}
                          {order.requiresTransparency && (
                            <span title="Transparency code required" className="inline-flex items-center gap-0.5 text-[9px] font-semibold bg-teal-100 text-teal-800 border border-teal-300 px-1 py-px rounded">
                              <ShieldCheck size={8} /> T
                            </span>
                          )}
                          {(order.orderSource === 'amazon' || order.orderSource === 'backmarket') && order.ssOrderId == null && !order.shipToCity && (
                            <button
                              onClick={async (e) => {
                                e.stopPropagation()
                                const btn = e.currentTarget
                                btn.disabled = true
                                btn.textContent = '…'
                                try {
                                  const res = await fetch(`/api/orders/${order.id}/ss-pull`, { method: 'POST' })
                                  const data = await res.json()
                                  if (data.found) {
                                    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, ssOrderId: data.ssOrderId } : o))
                                    btn.textContent = '✓'
                                    btn.className = btn.className.replace('bg-yellow-100 text-yellow-800 border-yellow-300', 'bg-green-100 text-green-800 border-green-300')
                                  } else {
                                    btn.textContent = '✗'
                                    btn.title = data.error ?? 'Not found in ShipStation'
                                    setTimeout(() => { btn.textContent = 'SS Pull'; btn.disabled = false }, 2000)
                                  }
                                } catch {
                                  btn.textContent = '✗'
                                  setTimeout(() => { btn.textContent = 'SS Pull'; btn.disabled = false }, 2000)
                                }
                              }}
                              title="Pull this order from ShipStation"
                              className="inline-flex items-center gap-0.5 text-[9px] font-semibold bg-yellow-100 text-yellow-800 border border-yellow-300 px-1 py-px rounded hover:bg-yellow-200 transition-colors cursor-pointer"
                            >
                              <Link2 size={8} /> SS
                            </button>
                          )}
                          {order.isBuyerRequestedCancel && (
                            <span title={order.buyerCancelReason ? `Buyer cancel reason: ${order.buyerCancelReason}` : 'Buyer requested cancellation'}
                              className="inline-flex items-center gap-0.5 text-[9px] font-semibold bg-amber-100 text-amber-800 border border-amber-300 px-1 py-px rounded">
                              <AlertTriangle size={8} /> CANCEL
                            </span>
                          )}
                          {order.weightDimsRequested && !wdProcessed && (
                            order.weightDimsEnteredAt ? (
                              <span title={`Weight & dims entered: ${order.weightDimsText ?? ''}`} className="inline-flex items-center gap-0.5 text-[9px] font-bold bg-green-600 text-white px-1 py-px rounded whitespace-nowrap">
                                <Scale size={8} /> W&amp;D ✓
                              </span>
                            ) : (
                              <span title="Warehouse: enter weight & dimensions for this order" className="inline-flex items-center gap-0.5 text-[9px] font-bold bg-yellow-400 text-yellow-950 px-1 py-px rounded animate-pulse whitespace-nowrap">
                                <Scale size={8} /> ENTER WEIGHT &amp; DIMS
                              </span>
                            )
                          )}
                          {needsSerialize && (
                            <span title="Order processor flagged this order — warehouse: please serialize it" className="inline-flex items-center gap-0.5 text-[9px] font-bold bg-violet-600 text-white px-1 py-px rounded animate-pulse whitespace-nowrap">
                              <ScanLine size={8} /> PLEASE SERIALIZE
                              <button onClick={e => { e.stopPropagation(); clearPleaseSerialize(order) }} title="Clear please-serialize request" className="ml-0.5 hover:text-violet-200">
                                <X size={8} />
                              </button>
                            </span>
                          )}
                        </div>
                        <a
                          href={order.orderSource === 'backmarket'
                            ? `https://www.backmarket.com/dashboard/sales/orders/${order.amazonOrderId}`
                            : `https://sellercentral.amazon.com/orders-v3/order/${order.amazonOrderId}`}
                          target="_blank" rel="noopener noreferrer"
                          className="text-[11px] font-medium text-gray-600 dark:text-gray-300 hover:text-amazon-blue hover:underline"
                        >
                          {order.amazonOrderId}
                        </a>
                        {order.weightDimsRequested && (
                          <div className="flex items-center gap-1" onClick={e => e.stopPropagation()}>
                            {wdProcessed && <Scale size={10} className="text-gray-400 shrink-0" aria-label="Weight & dims" />}
                            <input
                              type="text"
                              key={order.weightDimsText ?? ''}
                              defaultValue={order.weightDimsText ?? ''}
                              placeholder="Enter weight & dims (e.g. 5 lb, 12×9×3 in)"
                              disabled={savingWeightDimsId === order.id}
                              onBlur={e => saveWeightDimsText(order, e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur() } }}
                              className={clsx('flex-1 min-w-0 h-6 px-1.5 text-[11px] rounded border bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-1',
                                wdProcessed
                                  ? 'border-gray-300 dark:border-gray-600 focus:ring-gray-400'
                                  : 'border-yellow-400 focus:ring-yellow-500')}
                            />
                            {savingWeightDimsId === order.id
                              ? <RefreshCcw size={10} className="animate-spin text-gray-400 shrink-0" />
                              : <button onClick={() => clearWeightDimsRequest(order)} title="Clear weight & dims request" className="text-gray-300 hover:text-red-500 shrink-0"><X size={11} /></button>}
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                  {/* Customer + Ship To / Tracking */}
                  <td className="px-3 py-2 whitespace-nowrap align-top">
                    <div className="flex flex-col gap-0.5">
                      <span className="flex items-center gap-1 max-w-[150px]">
                        <span className="text-xs font-medium text-gray-800 dark:text-gray-200 truncate" title={order.shipToName ?? order.wholesaleCustomerName ?? ''}>
                          {order.shipToName ?? order.wholesaleCustomerName ?? '—'}
                        </span>
                        {(order.customerOrderCount ?? 0) > 1 && (
                          <span title={`${order.customerOrderCount} orders from this customer — possible wholesale lead`}
                            className="shrink-0 text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                            ({order.customerOrderCount})
                          </span>
                        )}
                      </span>
                      <span className="text-[11px] text-gray-500 dark:text-gray-400">
                        {(() => {
                          const tn = order.label?.trackingNumber ?? ((activeTab === 'shipped') ? order.shipTracking : null)
                          if ((activeTab === 'awaiting' || activeTab === 'shipped') && tn) {
                            return (
                              <span className="flex flex-col gap-0.5">
                                <a
                                  href={trackingUrl(tn)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={tn}
                                  className={clsx(
                                    'font-mono text-[10px] font-medium hover:underline block max-w-[130px] truncate',
                                    order.label ? 'text-purple-700' : 'text-emerald-700',
                                  )}
                                >
                                  {tn}
                                </a>
                                {activeTab === 'shipped' && trackingStatusBadge(trackingMap[tn], trackingLoading.has(tn))}
                              </span>
                            )
                          }
                          return [order.shipToCity, order.shipToState].filter(Boolean).join(', ') || '—'
                        })()}
                      </span>
                    </div>
                  </td>
                  {/* Dates — Purchase / Ship By / Deliver By stacked */}
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="flex flex-col gap-px">
                      <span className="text-[11px] text-gray-500">{fmtDate(order.purchaseDate)}</span>
                      {(() => {
                        // For BM orders, latestDeliveryDate is the dispatch deadline (ship-by)
                        const shipByDate = order.latestShipDate
                          ?? (order.orderSource === 'backmarket' ? order.latestDeliveryDate : null)
                        if (!shipByDate) return null
                        const dayDiff = shipByDiff(shipByDate)
                        const [sy, sm, sd] = pstDateStr(shipByDate).split('-').map(Number)
                        const label = dayDiff === 0
                          ? 'Today'
                          : new Date(sy, sm - 1, sd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                        const isShippedOrder = order.workflowStatus === 'SHIPPED'
                        return (
                          <span className={clsx('text-[11px]',
                            isShippedOrder ? 'text-gray-500' :
                            dayDiff < 0  ? 'text-red-600 font-semibold' :
                            dayDiff === 0 ? 'text-amber-600 font-semibold' :
                            'text-gray-600 font-semibold'
                          )}>
                            {!isShippedOrder && dayDiff < 0 && '⚠ '}Ship {label}
                          </span>
                        )
                      })()}
                      {order.latestDeliveryDate && order.orderSource !== 'backmarket' ? (() => {
                        const [dy, dm, dd] = pstDateStr(order.latestDeliveryDate).split('-').map(Number)
                        const label = new Date(dy, dm - 1, dd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
                        return <span className="text-[11px] text-gray-400">Del {label}</span>
                      })() : null}
                    </div>
                  </td>
                  {/* Item + Qty — SKU + Product name, qty as N× prefix */}
                  <td className="px-3 py-2">
                    <div className={clsx('flex flex-col', multi && 'divide-y divide-gray-200')}>
                      {order.items.map(i => {
                        const sku = i.internalSku ?? i.sellerSku ?? null
                        return (
                        <div key={i.id} className={clsx('flex items-start gap-1.5 leading-snug', multi && 'py-1 first:pt-0 last:pb-0')}>
                          <span className={clsx('mt-1 shrink-0 text-[11px] tabular-nums', i.quantityOrdered > 1 ? 'font-bold text-red-600' : 'font-medium text-gray-400')}>{i.quantityOrdered}×</span>
                          <div className="min-w-0">
                            {sku ? (
                              <>
                                <span className="inline-flex items-center gap-1 rounded-full border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 pl-2.5 pr-2 py-0.5 whitespace-nowrap">
                                  <span className="text-[13px] font-semibold text-gray-900 dark:text-gray-100 leading-tight">{sku}</span>
                                  {i.mappedGradeName && <GradeBadge grade={i.mappedGradeName} size="xs" />}
                                </span>
                                {i.title && <span className="block text-[10px] text-gray-400 truncate max-w-[150px] mt-0.5" title={i.title}>{i.title}</span>}
                              </>
                            ) : (
                              // No SKU (accessorial / manual item): show the name prominently,
                              // boxed and bold, wrapping instead of truncating.
                              <span className="inline-flex items-start gap-1 rounded-md border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/30 px-2 py-1 max-w-[260px]">
                                <span className="text-[12px] font-bold text-gray-900 dark:text-gray-100 leading-snug whitespace-normal break-words">{i.title ?? 'Accessory'}</span>
                                {i.mappedGradeName && <GradeBadge grade={i.mappedGradeName} size="xs" />}
                              </span>
                            )}
                          </div>
                        </div>
                      )})}
                    </div>
                  </td>
                  {/* Total */}
                  <td className="px-3 py-2 text-right whitespace-nowrap text-xs font-semibold text-gray-800 dark:text-gray-200 tabular-nums">{orderTotal(order)}</td>
                  {/* Shipping — status + method, package preset */}
                  <td className="px-3 py-2 whitespace-nowrap align-top">
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-col gap-0.5">
                        <span className={clsx('inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium w-fit',
                          WORKFLOW_BADGE[order.workflowStatus] ?? 'bg-gray-100 text-gray-600 border border-gray-200')}>
                          {WORKFLOW_LABEL[order.workflowStatus] ?? order.workflowStatus}
                        </span>
                        {order.orderSource === 'wholesale' ? (
                          order.shipCarrier
                            ? <span className="text-[10px] text-emerald-600 font-medium">{order.shipCarrier}</span>
                            : null
                        ) : order.shipmentServiceLevel ? (
                          <span className={clsx('text-[10px] font-medium',
                            /next.?day|overnight|priority/i.test(order.shipmentServiceLevel) ? 'text-red-600' :
                            /second.?day|2.?day|expedited/i.test(order.shipmentServiceLevel) ? 'text-orange-600' :
                            /same.?day/i.test(order.shipmentServiceLevel) ? 'text-purple-600' : 'text-gray-500',
                          )}>
                            {order.shipmentServiceLevel}
                          </span>
                        ) : null}
                      </div>
                      <div>
                        {defaultPresetApplyingIds.has(order.id) ? (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-teal-600">
                            <RefreshCcw size={10} className="animate-spin" /> …
                          </span>
                        ) : order.appliedPackagePreset ? (
                          <span className="inline-flex items-center rounded-full bg-teal-100 text-teal-700 px-2 py-0.5 text-[10px] font-medium">
                            {order.appliedPackagePreset.name}
                          </span>
                        ) : (
                          <span className="text-gray-300 text-[10px]">—</span>
                        )}
                      </div>
                    </div>
                  </td>
                  {/* Rate — dedicated right-aligned column so amounts line up regardless of preset width */}
                  <td className="px-3 py-2 text-right align-top whitespace-nowrap">
                    {(() => {
                      // Transient / error states show as their own momentary pills.
                      const clientRating = ratingOrderIds.has(order.id) || pkgRatingOrderIds.has(order.id) || rateShopAppliedIds.has(order.id)
                      const autoCandidate = autoShopping
                        && (order.orderSource === 'amazon' || order.orderSource === 'backmarket')
                        && order.workflowStatus !== 'SHIPPED'
                        && order.autoProcessStatus !== 'SKIPPED'
                      if (!showShippedPrintCol && (clientRating || (autoCandidate && !order.presetRateAmount && !order.presetRateError))) {
                        return (
                          <div className="ml-auto flex w-[128px] h-[56px] items-center justify-center overflow-hidden rounded-xl border border-slate-200 dark:border-gray-700 bg-slate-50/80 dark:bg-gray-800/40 px-2.5 py-1 shadow-sm">
                            {autoCandidate ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-300 animate-pulse" title="Auto Process is shopping rates for this order">
                                <Zap size={10} className="fill-amber-400 text-amber-600" /> Shopping…
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-600">
                                <RefreshCcw size={10} className="animate-spin" /> Rating…
                              </span>
                            )}
                          </div>
                        )
                      }
                      if (!showShippedPrintCol && order.presetRateError) {
                        return (
                          <div title={order.presetRateError} className="ml-auto flex w-[128px] h-[56px] flex-col items-end justify-center gap-0.5 overflow-hidden cursor-help rounded-xl border border-red-200 bg-red-50/70 dark:border-red-800 dark:bg-red-900/20 px-2.5 py-1 shadow-sm">
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600"><AlertCircle size={10} className="shrink-0" /> Rate error</span>
                            <span className="text-[9px] text-red-400 leading-tight text-right line-clamp-2 break-words whitespace-normal">{order.presetRateError}</span>
                          </div>
                        )
                      }

                      // Unified summary: carrier + cost + method + auto/skip status in
                      // one clean rounded box. Shipped tab shows the ACTUAL paid values;
                      // other tabs show the shopped preset rate.
                      const cost = showShippedPrintCol
                        ? (order.label?.shipmentCost ?? (order.actualShippingCost != null ? String(order.actualShippingCost) : null))
                        : (order.presetRateAmount ?? null)
                      const carrier = showShippedPrintCol ? (order.label?.carrier ?? order.shipCarrier ?? null) : order.presetRateCarrier
                      const service = showShippedPrintCol ? (order.label?.serviceCode ?? order.shipmentServiceLevel ?? null) : order.presetRateService
                      const hasRate = cost != null || !!carrier || !!service
                      const autoStatus = (order.autoProcessStatus === 'AUTO_PROCESSED' || order.autoProcessStatus === 'SKIPPED') ? order.autoProcessStatus : null

                      if (!hasRate && !autoStatus) return (
                        <div className="ml-auto flex w-[128px] h-[56px] items-center justify-center rounded-xl border border-slate-200/70 dark:border-gray-700/60 bg-slate-50/40 dark:bg-gray-800/20 px-2.5 py-1">
                          <span className="text-gray-300 dark:text-gray-600 text-[11px]">—</span>
                        </div>
                      )

                      return (
                        <div className="ml-auto flex w-[128px] h-[56px] flex-col items-end justify-center gap-0.5 overflow-hidden rounded-xl border border-slate-200 dark:border-gray-700 bg-slate-50/80 dark:bg-gray-800/40 px-2.5 py-1 shadow-sm"
                          title={showShippedPrintCol ? 'Actual shipping paid' : undefined}>
                          {hasRate && (
                            <div className="flex w-full items-center justify-between gap-1.5">
                              <span className="shrink-0">{carrier && <CarrierLogo carrierCode={carrier} serviceName={service} size={20} />}</span>
                              {cost != null && (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-gray-900 dark:text-gray-100 tabular-nums">
                                  {!showShippedPrintCol && autoShopping && <Zap size={10} className="fill-amber-400 text-amber-600 shrink-0" />}
                                  {fmt(cost)}
                                </span>
                              )}
                            </div>
                          )}
                          {hasRate && service && (
                            <span className="text-[9px] text-gray-400 leading-none text-right whitespace-nowrap max-w-full truncate">{service}</span>
                          )}
                          {autoStatus === 'AUTO_PROCESSED' && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-emerald-600 dark:text-emerald-400 leading-none" title="Auto Processed — label batch started by Auto Process">
                              <Zap size={9} className="fill-emerald-400 text-emerald-600 shrink-0" /> Auto Processed
                            </span>
                          )}
                          {autoStatus === 'SKIPPED' && (
                            <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-orange-600 dark:text-orange-400 leading-none" title={`Skipped by Auto Process: ${order.autoProcessSkipReason?.trim() || 'No reason recorded'}`}>
                              <AlertTriangle size={9} className="shrink-0" /> Skipped
                            </span>
                          )}
                        </div>
                      )
                    })()}
                  </td>
                  {/* Action column */}
                  {showProcessCol && (
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1">
                        {order.orderSource === 'wholesale' ? (
                          <button onClick={() => setWholesaleProcessOrder(order)}
                            className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-emerald-600 text-white hover:bg-emerald-700">
                            <ClipboardCheck size={10} /> Process
                          </button>
                        ) : (
                          <>
                            <button onClick={() => setProcessOrder(order)}
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-amazon-blue text-white hover:bg-blue-700">
                              <ClipboardCheck size={10} /> Process
                            </button>
                            <button onClick={() => handleCancel(order)} disabled={cancellingId === order.id}
                              title="Cancel order" className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40 transition-colors">
                              {cancellingId === order.id ? <RefreshCcw size={10} className="animate-spin" /> : <XCircle size={11} />}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  )}
                  {showShipCol && (
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      {order.orderSource === 'wholesale' ? (
                        <div className="flex items-center justify-center gap-1">
                          {(() => {
                            const wsTotalSerializable = order.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
                            const wsAssigned = order.serialAssignments?.length ?? 0
                            const wsFullySerialized = wsTotalSerializable > 0 && wsAssigned >= wsTotalSerializable
                            const wsPartiallySerialized = wsTotalSerializable > 0 && wsAssigned > 0 && wsAssigned < wsTotalSerializable
                            const wsNeedsSerialization = wsTotalSerializable > 0 && wsAssigned === 0

                            return (
                              <>
                                {/* Serialize button */}
                                {wsNeedsSerialization && (
                                  <button onClick={() => setWholesaleSerializeOrder(order)}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-purple-600 text-white hover:bg-purple-700 transition-colors">
                                    <Hash size={10} /> Serialize
                                  </button>
                                )}
                                {wsPartiallySerialized && (
                                  <button onClick={() => setWholesaleSerializeOrder(order)}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-purple-600 text-white hover:bg-purple-700 transition-colors">
                                    <Hash size={10} /> Serialize ({wsAssigned}/{wsTotalSerializable})
                                  </button>
                                )}
                                {wsFullySerialized && (
                                  <span className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-purple-50 text-purple-700 border border-purple-200">
                                    <CheckCircle2 size={10} /> Serialized
                                  </span>
                                )}
                                {/* Ship button — always visible for non-serializable, or when fully serialized, or as legacy all-at-once */}
                                {(wsTotalSerializable === 0 || wsFullySerialized || wsNeedsSerialization) && (
                                  <button onClick={() => setWholesaleShipOrder(order)}
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-emerald-600 text-white hover:bg-emerald-700 transition-colors">
                                    <Truck size={10} /> Ship
                                  </button>
                                )}
                                {/* Print shipping label — when a label has been generated for this order */}
                                {order.hasShippingLabel && (
                                  <button onClick={() => printWholesaleLabel(order.id)} disabled={printingLabelId === order.id}
                                    title="Open / print the generated shipping label"
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50">
                                    {printingLabelId === order.id ? <RefreshCcw size={10} className="animate-spin" /> : <Printer size={10} />} Print Label
                                  </button>
                                )}
                                {/* SN unserialize button — when serialized */}
                                {wsFullySerialized && (
                                  <button
                                    onClick={() => setUnserializeOrder(order)}
                                    title={`Serialized (${wsAssigned}/${wsTotalSerializable}) — click to manage`}
                                    className="inline-flex items-center gap-[3px] h-6 px-[5px] rounded-lg bg-gray-900 text-white hover:bg-slate-100 transition-colors cursor-pointer"
                                  >
                                    <svg width="14" height="12" viewBox="0 0 14 12" fill="none" xmlns="http://www.w3.org/2000/svg">
                                      <rect x="0" y="0" width="1.5" height="12" fill="white"/>
                                      <rect x="2.5" y="0" width="2.5" height="12" fill="white"/>
                                      <rect x="6" y="0" width="1" height="12" fill="white"/>
                                      <rect x="8" y="0" width="1.5" height="12" fill="white"/>
                                      <rect x="10.5" y="0" width="2.5" height="12" fill="white"/>
                                    </svg>
                                    <span className="text-[9px] font-bold tracking-wide leading-none">SN</span>
                                  </button>
                                )}
                              </>
                            )
                          })()}
                        </div>
                      ) : order.orderSource === 'backmarket' ? (
                        <div className="flex items-center justify-center gap-1">
                          {order.orderStatus === 'Unshipped' && !order.isReplacement ? (
                            <button
                              onClick={() => confirmBackMarketOrder(order)}
                              disabled={confirmingBmId === order.id}
                              className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-[#05C35E] text-white hover:bg-[#04a84f] disabled:opacity-50"
                            >
                              {confirmingBmId === order.id
                                ? <><RefreshCcw size={10} className="animate-spin" /> Confirming…</>
                                : <><CheckCircle2 size={10} /> Confirm</>}
                            </button>
                          ) : order.isReplacement ? null : (
                            <span className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-green-50 text-green-700 border border-green-200">
                              <CheckCircle2 size={10} /> Accepted
                            </span>
                          )}
                          {(order.orderStatus !== 'Unshipped' || order.isReplacement) && (
                            <>
                              <button onClick={() => setLabelOrder(order)}
                                className={clsx('inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium transition-colors',
                                  ssAccount ? 'bg-green-600 text-white hover:bg-green-700' : 'bg-gray-100 text-gray-500 hover:bg-gray-200')}>
                                <Truck size={10} /> Ship
                              </button>
                              <button onClick={() => setBmManualShipOrder(order)}
                                title="Manual Ship — enter carrier & tracking without rate shopping"
                                className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-orange-500 text-white hover:bg-orange-600 transition-colors">
                                <Truck size={10} /> Manual
                              </button>
                            </>
                          )}
                          <button onClick={() => handleUnprocess(order)} disabled={isUnprocessing} title="Unprocess — release inventory reservation"
                            className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-gray-400 hover:text-amber-600 hover:bg-amber-50 disabled:opacity-40 transition-colors">
                            {isUnprocessing ? <RefreshCcw size={10} className="animate-spin" /> : <RotateCcw size={10} />}
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-1">
                          {(() => {
                            const totalSerializable = order.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
                            const assigned = order.serialAssignments?.length ?? 0
                            const isFullySerialized = totalSerializable > 0 && assigned >= totalSerializable
                            return (
                              <>
                                {!isFullySerialized && (
                                  <button onClick={() => setLabelOrder(order)}
                                    className={clsx('inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium transition-colors',
                                      ssAccount ? 'bg-green-600 text-white hover:bg-green-700' : 'bg-gray-100 text-gray-500 hover:bg-gray-200')}>
                                    <Truck size={10} /> Ship
                                  </button>
                                )}
                                {isFullySerialized ? (
                                  <button onClick={() => setManualShipOrder(order)}
                                    title="Manual Ship — mark as shipped without marketplace push"
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-orange-500 text-white hover:bg-orange-600 transition-colors">
                                    <Truck size={10} /> Manual
                                  </button>
                                ) : (
                                  <button onClick={() => setVerifyOrder(order)}
                                    title="Assign serial numbers to items"
                                    className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-purple-500 text-white hover:bg-purple-600 transition-colors">
                                    <Hash size={10} /> Serialize
                                  </button>
                                )}
                                {totalSerializable > 0 && assigned >= totalSerializable && (
                                  <button
                                    onClick={() => setUnserializeOrder(order)}
                                    title={`Serialized (${assigned}/${totalSerializable}) — click to manage`}
                                    className="inline-flex items-center gap-[3px] h-6 px-[5px] rounded-lg bg-gray-900 text-white hover:bg-slate-100 transition-colors cursor-pointer"
                                  >
                                    <svg width="14" height="12" viewBox="0 0 14 12" fill="none" xmlns="http://www.w3.org/2000/svg">
                                      <rect x="0" y="0" width="1.5" height="12" fill="white"/>
                                      <rect x="2.5" y="0" width="2.5" height="12" fill="white"/>
                                      <rect x="6" y="0" width="1" height="12" fill="white"/>
                                      <rect x="8" y="0" width="1.5" height="12" fill="white"/>
                                      <rect x="10.5" y="0" width="2.5" height="12" fill="white"/>
                                    </svg>
                                    <span className="text-[9px] font-bold tracking-wide leading-none">SN</span>
                                  </button>
                                )}
                              </>
                            )
                          })()}
                          {/* Buy Shipping labels (manual upload / Nori retrieve) — Amazon MFN unshipped only */}
                          {canHaveUploadedLabels(order) && (() => {
                            const n = order._count?.labelUploads ?? 0
                            const tq = order.items.reduce((s, i) => s + i.quantityOrdered, 0)
                            const retrieving = retrievingLabelIds.has(order.amazonOrderId)
                            return (
                              <button onClick={() => setUploadLabelsOrder(order)}
                                title={retrieving ? 'Nori is retrieving labels from Amazon…' : 'Shipping labels — retrieve from Amazon (Nori) or upload Buy Shipping labels'}
                                className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 transition-colors">
                                {retrieving ? <RefreshCcw size={10} className="animate-spin" /> : <Upload size={10} />} Labels{n > 0 && <span className="tabular-nums"> {n}/{tq}</span>}
                              </button>
                            )
                          })()}
                          <button onClick={() => handleUnprocess(order)} disabled={isUnprocessing} title="Unprocess — release inventory reservation"
                            className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-gray-400 hover:text-amber-600 hover:bg-amber-50 disabled:opacity-40 transition-colors">
                            {isUnprocessing ? <RefreshCcw size={10} className="animate-spin" /> : <RotateCcw size={10} />}
                          </button>
                          <button onClick={() => handleCancel(order)} disabled={cancellingId === order.id}
                            title="Cancel order — release reservation" className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40 transition-colors">
                            {cancellingId === order.id ? <RefreshCcw size={10} className="animate-spin" /> : <XCircle size={11} />}
                          </button>
                        </div>
                      )}
                    </td>
                  )}
                  {showVerifyCol && (
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1">
                        {order.label && (
                          <button
                            type="button"
                            title="Print shipping label"
                            onClick={() => handlePrintLabel(order.id)}
                            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 hover:text-gray-700"
                          >
                            <Printer size={14} />
                          </button>
                        )}
                        <button onClick={() => setVerifyOrder(order)}
                          className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-purple-600 text-white hover:bg-purple-700">
                          <Hash size={10} /> Verify
                        </button>
                        {(() => {
                          const totalSerializable = order.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
                          const assigned = order.serialAssignments?.length ?? 0
                          const isFullySerialized = totalSerializable > 0 && assigned >= totalSerializable
                          return (
                            <>
                              {isFullySerialized && (
                                <button onClick={() => setManualShipOrder(order)}
                                  title="Manual Ship — mark as shipped without marketplace push"
                                  className="inline-flex items-center gap-1 h-6 px-1.5 rounded-lg text-[10px] font-medium bg-orange-500 text-white hover:bg-orange-600 transition-colors">
                                  <Truck size={10} />
                                </button>
                              )}
                              {totalSerializable > 0 && assigned >= totalSerializable && (
                                <button
                                  onClick={() => setUnserializeOrder(order)}
                                  title={`Serialized (${assigned}/${totalSerializable}) — click to manage`}
                                  className="inline-flex items-center gap-[3px] h-6 px-[5px] rounded-lg bg-gray-900 text-white hover:bg-slate-100 transition-colors cursor-pointer"
                                >
                                  <svg width="14" height="12" viewBox="0 0 14 12" fill="none" xmlns="http://www.w3.org/2000/svg">
                                    <rect x="0" y="0" width="1.5" height="12" fill="white"/>
                                    <rect x="2.5" y="0" width="2.5" height="12" fill="white"/>
                                    <rect x="6" y="0" width="1" height="12" fill="white"/>
                                    <rect x="8" y="0" width="1.5" height="12" fill="white"/>
                                    <rect x="10.5" y="0" width="2.5" height="12" fill="white"/>
                                  </svg>
                                  <span className="text-[9px] font-bold tracking-wide leading-none">SN</span>
                                </button>
                              )}
                            </>
                          )
                        })()}
                        {order.label && (
                          <button onClick={() => handleVoidLabel(order)} disabled={voidingId === order.id}
                            title="Void shipping label — moves order back to Unshipped"
                            className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-amber-500 hover:text-amber-700 hover:bg-amber-50 disabled:opacity-40 transition-colors">
                            {voidingId === order.id ? <RefreshCcw size={10} className="animate-spin" /> : <Ban size={11} />}
                          </button>
                        )}
                        <button onClick={() => handleCancel(order)} disabled={cancellingId === order.id}
                          title="Cancel order — release reservation" className="inline-flex items-center justify-center h-6 w-6 rounded-lg text-[10px] text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40 transition-colors">
                          {cancellingId === order.id ? <RefreshCcw size={10} className="animate-spin" /> : <XCircle size={11} />}
                        </button>
                      </div>
                    </td>
                  )}
                  {showReinstateCol && (
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      <button onClick={() => handleReinstate(order)} disabled={reinstatingId === order.id}
                        className="inline-flex items-center gap-1 h-6 px-2 rounded-lg text-[10px] font-medium bg-green-600 text-white hover:bg-green-700 disabled:opacity-40 transition-colors">
                        {reinstatingId === order.id
                          ? <RefreshCcw size={10} className="animate-spin" />
                          : <RotateCcw size={10} />
                        }
                        Reinstate
                      </button>
                    </td>
                  )}
                  {showShippedPrintCol && (
                    <td className="px-3 py-2 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-1">
                        {order.label && order.orderSource !== 'wholesale' && (
                          <button
                            type="button"
                            title="Print shipping label"
                            onClick={() => handlePrintLabel(order.id)}
                            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 hover:text-gray-700"
                          >
                            <Printer size={14} />
                          </button>
                        )}
                        {order.hasShippingLabel && order.orderSource === 'wholesale' && (
                          <button
                            type="button"
                            title="Print shipping label"
                            onClick={() => printWholesaleLabel(order.id)}
                            disabled={printingLabelId === order.id}
                            className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500 hover:text-gray-700 disabled:opacity-40"
                          >
                            {printingLabelId === order.id ? <RefreshCcw size={14} className="animate-spin" /> : <Printer size={14} />}
                          </button>
                        )}
                        <button
                          type="button"
                          title="Download invoice PDF"
                          onClick={() => void generateOrderInvoicePDF(order)}
                          className="p-1.5 rounded-lg hover:bg-blue-50 text-gray-500 hover:text-amazon-blue"
                        >
                          <FileText size={14} />
                        </button>
                        {order.label && order.orderSource !== 'wholesale' && (Date.now() - new Date(order.label.createdAt).getTime() < 24 * 60 * 60 * 1000) && (
                          <button
                            onClick={() => handleVoidLabel(order)}
                            disabled={voidingId === order.id}
                            title="Void shipping label"
                            className="p-1.5 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-40 transition-colors"
                          >
                            {voidingId === order.id ? <RefreshCcw size={12} className="animate-spin" /> : <Ban size={14} />}
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {(pagination.totalPages > 1 || pagination.total > 0) && (
        <div className="shrink-0 flex items-center justify-between rounded-b-2xl border border-slate-200/80 bg-white px-4 py-2 text-xs text-gray-500 shadow-sm">
          <div className="flex items-center gap-3">
            <span>{pagination.total} order{pagination.total !== 1 ? 's' : ''}</span>
            <label className="flex items-center gap-1.5">
              <span className="text-gray-400">Rows:</span>
              <select value={pageSize} onChange={e => setPageSize(Number(e.target.value))}
                className="h-8 rounded-xl border border-slate-200 px-2 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-amazon-blue/20">
                {[25, 50, 100, 200, 500].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
          {pagination.totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="p-1.5 rounded-xl hover:bg-slate-100 disabled:opacity-40"><ChevronLeft size={13} /></button>
              <span>Page {pagination.page} of {pagination.totalPages}</span>
              <button onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))} disabled={page === pagination.totalPages} className="p-1.5 rounded-xl hover:bg-slate-100 disabled:opacity-40"><ChevronRight size={13} /></button>
            </div>
          )}
        </div>
      )}
      </div>
      )}
    </div>
  )
}

// Named exports so the phone fulfillment page (/m/fulfillment) can reuse the
// exact same modals, types, and helpers as this desktop grid. The default
// export and all desktop behaviour above are unchanged.
export type {
  Order, OrderItem, ActiveTab, SSAccount, ShippingPreset, PackagePreset,
  OrderInventoryData, BulkOrderInventory, SyncJob, Pagination,
}
export {
  isMysteryOrder,
  ProcessOrderModal,
  BulkProcessModal,
  VerifyOrderModal,
  WholesaleProcessModal,
  WholesaleSerializeModal,
  WholesaleShipModal,
  UnserializeModal,
  ManualShipModal,
  BmShipModal,
  OrderDetailModal,
  ConnectSSModal,
  LabelPanel,
  PresetManagementModal,
  PackagePresetManagementModal,
  BatchHistoryModal,
  ShippingBatchesView,
  UploadLabelsModal,
  LabelBatchModal,
  SyncProgressRow,
}
