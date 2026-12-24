'use client'
/**
 * Phone UI for Order Fulfillment. Same APIs, filters, and tools as the desktop
 * /unshipped-orders grid. Complex tools (process, serialize, ship, labels,
 * presets, batches, order detail) reuse the desktop modals so behaviour cannot
 * drift. Presentation is phone-first: cards, bottom sheets, 16px inputs, 44px taps.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import {
  AlertCircle, AlertTriangle, Ban, CheckCircle2, Clock, Download, ExternalLink,
  FileText, Hash, History, Layers, Leaf, Link2, Loader2, MoreHorizontal, Package,
  Printer, RefreshCw, RotateCcw, Scale, ScanLine, Settings, SlidersHorizontal,
  Tag, Truck, Upload, X, XCircle, Zap,
} from 'lucide-react'
import GradeBadge from '@/components/GradeBadge'
import NoriControlPanel from '@/components/NoriControlPanel'
import PickListModal from '@/components/PickListModal'
import ShipByItemModal from '@/components/ShipByItemModal'
import { generateOrderInvoicePDF } from '@/lib/generate-order-invoice'
import { confirmReprint } from '@/lib/confirm-reprint'
import { canHaveUploadedLabels } from '@/lib/labels/eligibility'
import { detectCarrier, trackingUrl } from '@/lib/tracking-utils'
import { AmazonAccountDTO } from '@/types'
import { useAuth } from '@/context/AuthContext'
import { AutoProcessOrderBadge, AutoProcessSettingsModal, useAutoProcessStatus } from '@/components/AutoProcessPanel'
import { AutoProcessActivityStatus } from '@/components/AutoProcessActivity'
import {
  BatchHistoryModal, BmShipModal, BulkProcessModal, ConnectSSModal, LabelBatchModal,
  LabelPanel, ManualShipModal, OrderDetailModal, PackagePresetManagementModal,
  PresetManagementModal, ProcessOrderModal, ShippingBatchesView, SyncProgressRow,
  UnserializeModal, UploadLabelsModal, VerifyOrderModal, WholesaleProcessModal,
  WholesaleSerializeModal, WholesaleShipModal, isMysteryOrder,
  type ActiveTab, type BulkOrderInventory, type Order, type OrderInventoryData,
  type PackagePreset, type Pagination, type ShippingPreset, type SSAccount, type SyncJob,
} from '@/components/UnshippedOrders'
import {
  Btn, Chip, ErrorNote, Field, HeaderButton, HeaderSearch, MSheet, MobileHeader,
  Pager, SuccessNote, TapCheck, WarnNote, inputCls, selectCls,
} from '@/components/mobile/MobileKit'
import { useRegisterMobileRefresh } from '@/components/mobile/MobileRefresh'
import MarketplaceWatermark from './MarketplaceWatermark'
import './phone-frame.css'

type Channel = 'all' | 'amazon' | 'backmarket' | 'wholesale' | 'accessorial'
type TrackingInfo = { status: string; deliveredAt: string | null; estimatedDelivery: string | null }
type TrackingResult = TrackingInfo | { error: string }
type CancelFlagged = { id: string; amazonOrderId: string; olmNumber: number | null; buyerCancelReason: string | null; workflowStatus: string }

const TAB_KEY = 'orders_active_tab'
const TAB_LABEL: Record<ActiveTab, string> = {
  pending: 'Pending', unshipped: 'Unshipped', awaiting: 'Awaiting',
  shipped: 'Shipped', batches: 'Batches', cancelled: 'Cancelled',
}
const WORKFLOW_LABEL: Record<string, string> = {
  PENDING: 'Pending', PROCESSING: 'Unshipped', AWAITING_VERIFICATION: 'Awaiting',
  SHIPPED: 'Shipped', CANCELLED: 'Cancelled',
}
const WORKFLOW_BADGE: Record<string, string> = {
  PENDING: 'bg-yellow-100 text-yellow-800',
  PROCESSING: 'bg-orange-100 text-orange-800',
  AWAITING_VERIFICATION: 'bg-purple-100 text-purple-800',
  SHIPPED: 'bg-green-100 text-green-800',
  CANCELLED: 'bg-gray-100 text-gray-600',
}
const SORTS: { key: string; label: string }[] = [
  { key: 'purchaseDate', label: 'Purchase date' },
  { key: 'latestShipDate', label: 'Ship-by date' },
  { key: 'olmNumber', label: 'Order number' },
  { key: 'shipToName', label: 'Customer' },
  { key: 'shipToState', label: 'Ship-to state' },
  { key: 'sku', label: 'SKU' },
  { key: 'orderTotal', label: 'Total' },
  { key: 'workflowStatus', label: 'Status' },
  { key: 'presetRateAmount', label: 'Rate' },
]

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
function fmtMoney(v: string | number | null | undefined) {
  if (v == null || v === '') return '—'
  const n = typeof v === 'string' ? parseFloat(v) : v
  return Number.isFinite(n) ? usd.format(n) : '—'
}
function orderTotal(o: Order) {
  if (o.orderTotal) return fmtMoney(o.orderTotal)
  const sum = o.items.reduce((s, i) => s + (i.itemPrice ? parseFloat(i.itemPrice) : 0), 0)
  return sum > 0 ? fmtMoney(sum) : '—'
}
function orderLabel(o: Order) {
  if (o.orderSource === 'wholesale') return o.wholesaleOrderNumber ?? o.amazonOrderId
  return o.olmNumber != null ? `OLM-${o.olmNumber}` : o.amazonOrderId
}
function pstDateStr(iso: string) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
}
function shipByDiff(iso: string) {
  const ship = pstDateStr(iso)
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const [sy, sm, sd] = ship.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  return Math.round((new Date(sy, sm - 1, sd).getTime() - new Date(ty, tm - 1, td).getTime()) / 86400000)
}
function fmtShort(iso: string | null | undefined) {
  if (!iso) return '—'
  const [y, m, d] = pstDateStr(iso).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
function carrierLogo(carrier?: string | null, service?: string | null) {
  for (const key of [carrier, service].filter(Boolean).map(s => s!.toLowerCase())) {
    if (key.includes('usps') || key.includes('stamps')) return '/logos/usps.svg'
    if (key.includes('ups')) return '/logos/ups.svg'
    if (key.includes('fedex')) return '/logos/fedex.svg'
    if (key.includes('dhl')) return '/logos/dhl.svg'
  }
  return null
}
async function apiPost<T = unknown>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const text = await res.text()
  let data: unknown
  try { data = text ? JSON.parse(text) : {} } catch { throw new Error(text || `Request failed (${res.status})`) }
  if (!res.ok) throw new Error((data as { error?: string })?.error ?? `Request failed (${res.status})`)
  return data as T
}
function downloadLabelData(labelData: string, labelFormat: string, filename: string) {
  if (labelFormat === 'zpl') {
    const blob = new Blob([labelData], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = `${filename}.zpl`; a.click()
    URL.revokeObjectURL(url)
    return
  }
  const mime = labelFormat === 'pdf' ? 'application/pdf' : 'image/png'
  const blob = new Blob([Uint8Array.from(atob(labelData), c => c.charCodeAt(0))], { type: mime })
  window.open(URL.createObjectURL(blob), '_blank')
}

async function readSse(res: Response, onEvent: (evt: Record<string, unknown>) => void) {
  if (!res.ok || res.headers.get('content-type')?.includes('application/json')) {
    const data = await res.json().catch(() => ({})) as { error?: string }
    throw new Error(data.error ?? `${res.status}`)
  }
  const reader = res.body?.getReader()
  if (!reader) throw new Error('No response stream')
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.trim()
      if (!line.startsWith('data: ')) continue
      try {
        const evt = JSON.parse(line.slice(6)) as Record<string, unknown>
        if (evt.type === 'error') throw new Error(String(evt.error ?? 'Unknown error'))
        onEvent(evt)
      } catch (e) {
        if (e instanceof SyntaxError) continue
        throw e
      }
    }
  }
}

function PhoneModal({ children }: { children: React.ReactNode }) {
  return <div className="fulfillment-phone-frame">{children}</div>
}

export default function MobileFulfillment() {
  const [accounts, setAccounts] = useState<AmazonAccountDTO[]>([])
  const [accountId, setAccountId] = useState('')
  const [accountsError, setAccountsError] = useState<string | null>(null)

  const [tab, setTab] = useState<ActiveTab>('pending')
  useEffect(() => {
    try {
      const stored = localStorage.getItem(TAB_KEY) as ActiveTab | null
      if (stored) setTab(stored)
    } catch { /* */ }
  }, [])
  useEffect(() => { try { localStorage.setItem(TAB_KEY, tab) } catch { /* */ } }, [tab])

  const [orders, setOrders] = useState<Order[]>([])
  const [wholesaleOrders, setWholesaleOrders] = useState<Order[]>([])
  const [pagination, setPagination] = useState<Pagination>({ page: 1, pageSize: 50, total: 0, totalPages: 0 })
  const [loading, setLoading] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const [fetchKey, setFetchKey] = useState(0)
  const [sortBy, setSortBy] = useState('purchaseDate')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const [channel, setChannel] = useState<Channel>('all')
  const [filterPkg, setFilterPkg] = useState<'all' | 'assigned' | 'unassigned'>('all')
  const [prime, setPrime] = useState(false)
  const [dueToday, setDueToday] = useState(false)
  const [multiQty, setMultiQty] = useState(false)

  const [ssAccount, setSSAccount] = useState<SSAccount | null>(null)
  const [presets, setPresets] = useState<ShippingPreset[]>([])
  const [packagePresets, setPackagePresets] = useState<PackagePreset[]>([])
  const [selectedPresetId, setSelectedPresetId] = useState('')
  const [selectedPackagePresetId, setSelectedPackagePresetId] = useState('')
  const [presetShipDate, setPresetShipDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [fedexDirectOnly, setFedexDirectOnly] = useState(false)
  const [bulkCarrier, setBulkCarrier] = useState<'all' | 'ups' | 'fedex'>('all')

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [tabCounts, setTabCounts] = useState<{ pending: number; unshipped: number; awaiting: number; dueOutToday: number; shippedToday: number } | null>(null)
  const [activeBatchCount, setActiveBatchCount] = useState(0)
  const [lastSync, setLastSync] = useState<Record<string, { completedAt: string; trigger: string; totalSynced: number } | null>>({})

  const [syncing, setSyncing] = useState(false)
  const [syncSource, setSyncSource] = useState<'all' | 'amazon' | 'backmarket'>('all')
  const [syncStatus, setSyncStatus] = useState<SyncJob | null>(null)
  const [bmSyncStatus, setBmSyncStatus] = useState<SyncJob | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [showSyncBar, setShowSyncBar] = useState(false)
  const [ssEnriching, setSsEnriching] = useState(false)
  const [ssProgress, setSsProgress] = useState('')
  const [ssEnrichResult, setSsEnrichResult] = useState<{ enriched: number; addresses: number } | null>(null)
  const [refreshingSS, setRefreshingSS] = useState(false)
  const [autoRefreshSS, setAutoRefreshSS] = useState(false)
  const [autoRefreshMin, setAutoRefreshMin] = useState(15)
  // Auto Process (scheduled auto-labeling) — same as the desktop grid. While its
  // master switch is ON this page's ShipStation auto-refresh timer is paused;
  // the saved ssAutoRefresh / ssAutoRefreshMin values are never touched, so it
  // resumes when Auto Process turns off (by an admin or at midnight ET).
  const { user: authUser } = useAuth()
  const isAdmin = authUser?.role === 'ADMIN'
  const { enabled: autoProcessOn, activity: autoProcessActivity, refresh: refreshAutoProcessStatus, setEnabled: setAutoProcessOn } = useAutoProcessStatus()
  const [showAutoProcessModal, setShowAutoProcessModal] = useState(false)
  const onAutoProcessEnabledChange = useCallback((on: boolean) => { setAutoProcessOn(on); refreshAutoProcessStatus() }, [setAutoProcessOn, refreshAutoProcessStatus])
  const [lastSSRefresh, setLastSSRefresh] = useState<number | null>(null)

  const [checkingCancels, setCheckingCancels] = useState(false)
  const [cancelFlagged, setCancelFlagged] = useState<CancelFlagged[] | null>(null)
  const [cancelCheckedCount, setCancelCheckedCount] = useState<number | null>(null)
  const [cancelCheckError, setCancelCheckError] = useState<string | null>(null)
  const [cancelProgress, setCancelProgress] = useState<string | null>(null)

  const [retrievingLabelIds, setRetrievingLabelIds] = useState<Set<string>>(new Set())
  const [trackingMap, setTrackingMap] = useState<Record<string, TrackingResult>>({})
  const [trackingLoading, setTrackingLoading] = useState<Set<string>>(new Set())

  const [scanInput, setScanInput] = useState('')
  const [scanLoading, setScanLoading] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [shipByItem, setShipByItem] = useState<{ order: Order; serialNumber: string; serialSku: string } | null>(null)

  const [busyId, setBusyId] = useState<string | null>(null)
  const [voidMsg, setVoidMsg] = useState<string | null>(null)
  const [savingWeightId, setSavingWeightId] = useState<string | null>(null)

  const [toolsOpen, setToolsOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [sortOpen, setSortOpen] = useState(false)
  const [noriOpen, setNoriOpen] = useState(false)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [menuOrder, setMenuOrder] = useState<Order | null>(null)

  const [detailOrder, setDetailOrder] = useState<Order | null>(null)
  const [processOrder, setProcessOrder] = useState<Order | null>(null)
  const [verifyOrder, setVerifyOrder] = useState<Order | null>(null)
  const [labelOrder, setLabelOrder] = useState<Order | null>(null)
  const [uploadLabelsOrder, setUploadLabelsOrder] = useState<Order | null>(null)
  const [manualShipOrder, setManualShipOrder] = useState<Order | null>(null)
  const [unserializeOrder, setUnserializeOrder] = useState<Order | null>(null)
  const [wholesaleProcessOrder, setWholesaleProcessOrder] = useState<Order | null>(null)
  const [wholesaleSerializeOrder, setWholesaleSerializeOrder] = useState<Order | null>(null)
  const [wholesaleShipOrder, setWholesaleShipOrder] = useState<Order | null>(null)
  const [bmManualShipOrder, setBmManualShipOrder] = useState<Order | null>(null)
  const [showConnectSS, setShowConnectSS] = useState(false)
  const [showPresetModal, setShowPresetModal] = useState(false)
  const [showPackagePresetModal, setShowPackagePresetModal] = useState(false)
  const [showPickList, setShowPickList] = useState(false)
  const [showBatchHistory, setShowBatchHistory] = useState(false)
  const [showBatchConfirm, setShowBatchConfirm] = useState(false)
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null)
  const [bulkInventories, setBulkInventories] = useState<BulkOrderInventory[] | null>(null)

  const [applyingPreset, setApplyingPreset] = useState(false)
  const [applyingPackagePreset, setApplyingPackagePreset] = useState(false)
  const [applyingDefaults, setApplyingDefaults] = useState(false)
  const [rateShopping, setRateShopping] = useState(false)
  const [applyingBmRules, setApplyingBmRules] = useState(false)
  const [bulkProcessing, setBulkProcessing] = useState(false)
  const [bulkCancelling, setBulkCancelling] = useState(false)
  const [requestingWeight, setRequestingWeight] = useState(false)
  const [requestingSerialize, setRequestingSerialize] = useState(false)
  const [ratingIds, setRatingIds] = useState<Set<string>>(new Set())
  const [applyPresetResult, setApplyPresetResult] = useState<{ applied: number; total: number; errors: { amazonOrderId: string; error: string }[] } | null>(null)
  const [applyPkgResult, setApplyPkgResult] = useState<{ applied: number; total: number; errors: { amazonOrderId: string; error: string }[] } | null>(null)
  const [applyDefaultResult, setApplyDefaultResult] = useState<{ applied: number; total: number; skipped: number; errors: { amazonOrderId: string; error: string }[] } | null>(null)
  const [rateShopResult, setRateShopResult] = useState<{ applied: number; total: number; skipped: number; errors: { amazonOrderId: string; error: string }[] } | null>(null)
  const [bulkCancelResult, setBulkCancelResult] = useState<{ cancelled: number; total: number; errors: string[] } | null>(null)

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const bmPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const syncBarTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refresh = useCallback(() => setFetchKey(k => k + 1), [])
  useRegisterMobileRefresh(refresh)

  useEffect(() => { const t = setTimeout(() => { setSearch(searchInput); setPage(1) }, 300); return () => clearTimeout(t) }, [searchInput])

  useEffect(() => {
    fetch('/api/accounts').then(async r => {
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error ?? `${r.status}`) }
      return r.json()
    }).then((data: AmazonAccountDTO[]) => {
      if (!Array.isArray(data) || data.length === 0) { setAccountsError('No Amazon accounts connected.'); return }
      setAccounts(data); setAccountId(data[0].id)
    }).catch(err => setAccountsError(err.message))
  }, [])

  useEffect(() => {
    fetch('/api/shipstation/accounts').then(r => r.ok ? r.json() : []).then((data: SSAccount[]) => {
      if (Array.isArray(data)) setSSAccount(data[0] ?? null)
    }).catch(() => {})
  }, [])

  const fetchPresets = useCallback(() => {
    fetch('/api/shipping-presets').then(r => r.ok ? r.json() : []).then((data: ShippingPreset[]) => {
      if (!Array.isArray(data)) return
      setPresets(data)
      const def = data.find(p => p.isDefault)
      if (def) setSelectedPresetId(prev => prev || def.id)
    }).catch(() => {})
  }, [])
  const fetchPackagePresets = useCallback(() => {
    fetch('/api/package-presets').then(r => r.ok ? r.json() : []).then((data: PackagePreset[]) => {
      if (!Array.isArray(data)) return
      setPackagePresets(data)
      const def = data.find(p => p.isDefault)
      if (def) setSelectedPackagePresetId(prev => prev || def.id)
    }).catch(() => {})
  }, [])
  useEffect(() => { fetchPresets(); fetchPackagePresets() }, [fetchPresets, fetchPackagePresets])

  const fetchLastSync = useCallback(() => {
    fetch('/api/orders/sync?lastSync=true').then(r => r.ok ? r.json() : {}).then(setLastSync).catch(() => {})
  }, [])
  useEffect(() => { fetchLastSync() }, [fetchLastSync])

  useEffect(() => {
    const refreshDate = () => {
      const today = new Date().toLocaleDateString('en-CA')
      setPresetShipDate(d => (d < today ? today : d))
    }
    window.addEventListener('focus', refreshDate)
    document.addEventListener('visibilitychange', refreshDate)
    return () => { window.removeEventListener('focus', refreshDate); document.removeEventListener('visibilitychange', refreshDate) }
  }, [])

  useEffect(() => {
    try {
      setAutoRefreshSS(localStorage.getItem('ssAutoRefresh') === '1')
      const min = Number(localStorage.getItem('ssAutoRefreshMin'))
      if (Number.isFinite(min) && min > 0) setAutoRefreshMin(min)
      const last = Number(localStorage.getItem('ssLastRefresh'))
      if (Number.isFinite(last) && last > 0) setLastSSRefresh(last)
    } catch { /* */ }
  }, [])

  // Marketplace orders
  useEffect(() => {
    if (!accountId) return
    if (tab === 'batches' || channel === 'wholesale') {
      setOrders([]); setPagination({ page: 1, pageSize, total: 0, totalPages: 0 }); setLoading(false); setFetchError(null)
      return
    }
    let cancelled = false
    setLoading(true); setFetchError(null)
    const serverSortBy = sortBy === 'sku' ? 'purchaseDate' : sortBy
    const params = new URLSearchParams({ accountId, tab, page: String(page), pageSize: String(pageSize), sortBy: serverSortBy, sortDir })
    if (search) params.set('search', search)
    if (channel === 'amazon' || channel === 'backmarket') params.set('orderSource', channel)
    if (channel === 'accessorial') params.set('accessorial', '1')
    if (dueToday && (tab === 'pending' || tab === 'unshipped' || tab === 'awaiting')) params.set('dueToday', '1')
    fetch(`/api/orders?${params}`)
      .then(async res => { if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? `${res.status}`) } return res.json() })
      .then(({ data, pagination: p }) => { if (!cancelled) { setOrders(data); setPagination(p) } })
      .catch(err => { if (!cancelled) setFetchError(err instanceof Error ? err.message : String(err)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [accountId, tab, page, pageSize, search, sortBy, sortDir, fetchKey, channel, dueToday])

  useEffect(() => { setPage(1); setSelected(new Set()) }, [search, accountId, pageSize, tab, sortBy, sortDir, channel, dueToday])

  useEffect(() => {
    if (!accountId) return
    const params = new URLSearchParams({ accountId })
    if (channel === 'amazon' || channel === 'backmarket' || channel === 'wholesale') params.set('orderSource', channel)
    if (channel === 'accessorial') params.set('accessorial', '1')
    fetch(`/api/orders/counts?${params}`).then(r => r.ok ? r.json() : null).then(d => { if (d) setTabCounts(d) }).catch(() => {})
  }, [accountId, fetchKey, channel])

  useEffect(() => {
    let stopped = false
    const tick = () => {
      fetch('/api/orders/label-batch/active-count').then(r => r.ok ? r.json() : null)
        .then(d => { if (!stopped && d && typeof d.active === 'number') setActiveBatchCount(d.active) }).catch(() => {})
    }
    tick()
    const id = setInterval(tick, tab === 'batches' ? 4000 : 20000)
    return () => { stopped = true; clearInterval(id) }
  }, [tab, fetchKey])

  useEffect(() => {
    if (channel === 'amazon' || channel === 'backmarket' || channel === 'accessorial') { setWholesaleOrders([]); return }
    const statusMap: Partial<Record<ActiveTab, string>> = { pending: 'PENDING', unshipped: 'PROCESSING', shipped: 'SHIPPED', cancelled: 'CANCELLED' }
    const fulfillmentStatus = statusMap[tab]
    if (!fulfillmentStatus) { setWholesaleOrders([]); return }
    let cancelled = false
    const params = new URLSearchParams({ fulfillmentStatus })
    if (search) params.set('search', search)
    fetch(`/api/wholesale/orders/for-grid?${params}`)
      .then(r => r.ok ? r.json() : { data: [] })
      .then(({ data }: { data: Order[] }) => { if (!cancelled) setWholesaleOrders(Array.isArray(data) ? data : []) })
      .catch(() => { if (!cancelled) setWholesaleOrders([]) })
    return () => { cancelled = true }
  }, [tab, search, fetchKey, channel])

  useEffect(() => {
    if (tab !== 'unshipped') { setRetrievingLabelIds(new Set()); return }
    let stop = false
    const tick = () => fetch('/api/orders/label-retrievals/pending')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!stop && Array.isArray(d?.pending)) setRetrievingLabelIds(new Set<string>(d.pending)) })
      .catch(() => {})
    tick()
    const id = window.setInterval(tick, 8_000)
    return () => { stop = true; clearInterval(id) }
  }, [tab, fetchKey])

  const displayOrders = useMemo(() => {
    let merged = [...orders, ...wholesaleOrders]
    if (filterPkg === 'assigned') merged = merged.filter(o => o.appliedPackagePresetId)
    else if (filterPkg === 'unassigned') merged = merged.filter(o => !o.appliedPackagePresetId)
    if (prime) merged = merged.filter(o => o.isPrime)
    if (multiQty) merged = merged.filter(o => o.items.reduce((s, i) => s + (i.quantityOrdered ?? 0), 0) > 1)
    const effectiveDate = (o: Order) =>
      o.orderSource === 'wholesale' ? new Date(o.lastUpdateDate ?? o.purchaseDate).getTime() : new Date(o.purchaseDate).getTime()
    return merged.sort((a, b) => {
      let cmp = 0
      switch (sortBy) {
        case 'sku': cmp = (a.items[0]?.sellerSku ?? '').localeCompare(b.items[0]?.sellerSku ?? ''); break
        case 'olmNumber': cmp = (a.olmNumber ?? 0) - (b.olmNumber ?? 0); break
        case 'orderTotal': cmp = parseFloat(a.orderTotal ?? '0') - parseFloat(b.orderTotal ?? '0'); break
        case 'shipToName': cmp = (a.shipToName ?? a.wholesaleCustomerName ?? '').localeCompare(b.shipToName ?? b.wholesaleCustomerName ?? ''); break
        case 'shipToState': cmp = (a.shipToState ?? '').localeCompare(b.shipToState ?? ''); break
        case 'workflowStatus': cmp = (a.workflowStatus ?? '').localeCompare(b.workflowStatus ?? ''); break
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
          if (dA == null && dB == null) cmp = 0
          else if (dA == null) return 1
          else if (dB == null) return -1
          else cmp = dA - dB
          break
        }
        default: cmp = effectiveDate(a) - effectiveDate(b)
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [orders, wholesaleOrders, sortBy, sortDir, filterPkg, prime, multiQty])

  useEffect(() => {
    if (tab !== 'shipped' || displayOrders.length === 0) return
    const trackable = displayOrders.map(o => o.label?.trackingNumber ?? o.shipTracking).filter((tn): tn is string => {
      if (!tn) return false
      const c = detectCarrier(tn)
      return c === 'UPS' || c === 'FEDEX'
    })
    const unique = Array.from(new Set(trackable)).filter(tn => !trackingMap[tn])
    if (unique.length === 0) return
    setTrackingLoading(prev => { const n = new Set(prev); unique.forEach(tn => n.add(tn)); return n })
    let cancelled = false
    ;(async () => {
      for (let i = 0; i < unique.length; i += 20) {
        if (cancelled) break
        const batch = unique.slice(i, i + 20)
        try {
          const res = await fetch('/api/ups/batch-track', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trackingNumbers: batch }) })
          if (res.ok) {
            const data: { results: Record<string, TrackingResult> } = await res.json()
            if (!cancelled) setTrackingMap(prev => ({ ...prev, ...data.results }))
          }
        } catch { /* */ }
        if (!cancelled) setTrackingLoading(prev => { const n = new Set(prev); batch.forEach(tn => n.delete(tn)); return n })
      }
    })()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, displayOrders])

  const selectedAllBackmarket = useMemo(() => {
    if (selected.size === 0) return false
    const byId = new Map(displayOrders.map(o => [o.id, o]))
    return Array.from(selected).every(id => byId.get(id)?.orderSource === 'backmarket')
  }, [selected, displayOrders])

  const batchEligible = useMemo(() => Array.from(selected).filter(id => {
    const o = orders.find(x => x.id === id)
    if (!o || o.presetRateError) return false
    if (!(o.presetRateId || o.presetRateCarrier || o.presetRateAmount)) return false
    const total = o.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
    const assigned = o.serialAssignments?.length ?? 0
    if (total > 0 && assigned >= total) return false
    return true
  }), [selected, orders])

  const filterCount = (channel !== 'all' ? 1 : 0) + (filterPkg !== 'all' ? 1 : 0) + (prime ? 1 : 0) + (dueToday ? 1 : 0) + (multiQty ? 1 : 0)
  const dueCount = tabCounts?.dueOutToday ?? 0
  const allVisibleSelected = displayOrders.length > 0 && displayOrders.every(o => selected.has(o.id))

  function toggleSelect(id: string) {
    setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  }
  function toggleSelectAll() {
    setSelected(allVisibleSelected ? new Set() : new Set(displayOrders.map(o => o.id)))
  }

  function dismissSyncBarLater() {
    if (syncBarTimer.current) clearTimeout(syncBarTimer.current)
    syncBarTimer.current = setTimeout(() => setShowSyncBar(false), 5_000)
  }
  function startPoll(jobId: string, ref: typeof pollRef, setSt: typeof setSyncStatus, onDone: () => void, errorPrefix: string) {
    ref.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/orders/sync?jobId=${jobId}`)
        if (!res.ok) return
        const job: SyncJob = await res.json()
        setSt(job)
        if (job.status === 'COMPLETED' || job.status === 'FAILED') {
          clearInterval(ref.current!); ref.current = null
          if (job.status === 'FAILED') setSyncError(prev => prev ? `${prev}; ${errorPrefix}` : (job.errorMessage ?? errorPrefix))
          onDone()
        }
      } catch { /* */ }
    }, 5_000)
  }

  async function refreshShipStation() {
    if (refreshingSS) return
    setRefreshingSS(true)
    const toastId = toast.loading('Refreshing ShipStation stores…')
    try {
      const res = await fetch('/api/shipstation/refresh', { method: 'POST' })
      const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string; inProgress?: boolean; statusError?: string | null; stores?: { name: string; refreshStatus: string | null; refreshDate: string | null }[] }
      if (!res.ok || !data.ok) throw new Error(data.error ?? `ShipStation refresh failed (HTTP ${res.status})`)
      const lines = (data.stores ?? []).map(st => `${st.name}: ${st.refreshStatus ?? 'unknown'}${st.refreshDate ? ` · ${new Date(st.refreshDate).toLocaleString()}` : ''}`)
      if (data.statusError) lines.push(`Could not read store statuses: ${data.statusError}`)
      toast.success(data.inProgress ? 'ShipStation refresh started (still in progress)' : 'ShipStation refresh requested', {
        id: toastId, description: lines.length ? lines.join('\n') : data.message, duration: 10_000,
      })
      const now = Date.now()
      setLastSSRefresh(now)
      try { localStorage.setItem('ssLastRefresh', String(now)) } catch { /* */ }
      setTimeout(() => refresh(), 5_000)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ShipStation refresh failed', { id: toastId })
    } finally { setRefreshingSS(false) }
  }
  const refreshSSRef = useRef(refreshShipStation)
  refreshSSRef.current = refreshShipStation
  // Paused (not cleared) while Auto Process is ON — restarts from the saved
  // setting when the status poll sees it turned off.
  useEffect(() => {
    if (!autoRefreshSS || !ssAccount || autoProcessOn) return
    const id = window.setInterval(() => { refreshSSRef.current() }, Math.max(1, autoRefreshMin) * 60_000)
    return () => clearInterval(id)
  }, [autoRefreshSS, autoRefreshMin, ssAccount, autoProcessOn])

  async function checkShipStationSync() {
    if (!accountId) return
    const useSelected = selected.size > 0
    const orderIds = useSelected ? Array.from(selected) : undefined
    setSsEnriching(true); setSsEnrichResult(null)
    setSsProgress(useSelected ? `0/${selected.size} checked` : 'Starting…')
    try {
      const res = await fetch('/api/orders/enrich-shipstation', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, orderIds }),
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
          else if (evt.phase === 'done') { finalResult = { enriched: evt.enriched, addresses: evt.addresses }; setSsProgress('') }
          else if (evt.phase === 'error') throw new Error(evt.error)
        }
      }
      if (finalResult) {
        setSsEnrichResult(finalResult)
        if (finalResult.enriched > 0 || finalResult.addresses > 0) refresh()
      }
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'SS check failed')
    } finally { setSsEnriching(false); setSsProgress('') }
  }

  async function startSync() {
    if (!accountId) return
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
    if (bmPollRef.current) { clearInterval(bmPollRef.current); bmPollRef.current = null }
    setSyncing(true); setSyncStatus(null); setBmSyncStatus(null); setSyncError(null)
    setShowSyncBar(true); setSsEnrichResult(null)
    // Parity with the desktop grid: Sync also kicks a ShipStation store refresh
    // (fire-and-forget) so SS picks up new orders alongside the marketplace sync.
    if (ssAccount) refreshShipStation()
    try {
      const { jobId, bmJobId } = await apiPost<{ jobId?: string; bmJobId?: string }>('/api/orders/sync', { accountId, source: syncSource })
      let amazonDone = !jobId
      let bmDone = !bmJobId
      const checkAllDone = () => {
        if (amazonDone && bmDone) {
          setSyncing(false); refresh(); fetchLastSync()
          if (accountId && (syncSource === 'amazon' || syncSource === 'all')) checkShipStationSync().finally(() => dismissSyncBarLater())
          else dismissSyncBarLater()
        }
      }
      if (jobId) startPoll(jobId, pollRef, setSyncStatus, () => { amazonDone = true; checkAllDone() }, 'Amazon sync failed')
      if (bmJobId) startPoll(bmJobId, bmPollRef, setBmSyncStatus, () => { bmDone = true; checkAllDone() }, 'BM sync failed')
      if (!jobId && !bmJobId) { setSyncing(false); setSyncError('No sync sources available'); dismissSyncBarLater() }
    } catch (err) { setSyncError(err instanceof Error ? err.message : String(err)); setSyncing(false); dismissSyncBarLater() }
  }

  async function resetSync() {
    if (!accountId) return
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
    if (bmPollRef.current) { clearInterval(bmPollRef.current); bmPollRef.current = null }
    try { await fetch(`/api/orders/sync?accountId=${encodeURIComponent(accountId)}`, { method: 'DELETE' }) } catch { /* */ }
    setSyncing(false); setSyncStatus(null); setBmSyncStatus(null); setSyncError(null)
    setSsEnriching(false); setSsEnrichResult(null); setShowSyncBar(false)
  }

  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current)
    if (bmPollRef.current) clearInterval(bmPollRef.current)
    if (syncBarTimer.current) clearTimeout(syncBarTimer.current)
  }, [])

  async function checkCancellations() {
    if (!accountId) return
    setCheckingCancels(true); setCancelCheckError(null); setCancelFlagged(null); setCancelCheckedCount(null); setCancelProgress(null)
    try {
      const resp = await fetch('/api/orders/check-cancellations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId }),
      })
      const ct = resp.headers.get('content-type') ?? ''
      if (ct.includes('application/json')) {
        const data = await resp.json()
        if (!resp.ok) throw new Error(data.error ?? 'Check failed')
        setCancelFlagged(data.flagged ?? []); setCancelCheckedCount(data.checked ?? 0)
        return
      }
      const reader = resp.body?.getReader()
      if (!reader) throw new Error('No response stream')
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const evt = JSON.parse(line.slice(6))
          if (evt.type === 'progress') setCancelProgress(`Checking ${evt.checked} of ${evt.total}…`)
          else if (evt.type === 'done') { setCancelFlagged(evt.flagged ?? []); setCancelCheckedCount(evt.checked ?? 0); refresh() }
          else if (evt.type === 'error') throw new Error(evt.error)
        }
      }
    } catch (err) {
      setCancelCheckError(err instanceof Error ? err.message : 'Check failed')
    } finally { setCheckingCancels(false); setCancelProgress(null) }
  }

  async function handleScanSerial(sn: string) {
    if (!sn.trim() || !accountId) return
    setScanLoading(true); setScanError(null)
    try {
      const lookupRes = await fetch(`/api/serials/lookup?sn=${encodeURIComponent(sn.trim())}`)
      if (!lookupRes.ok) {
        const j = await lookupRes.json().catch(() => ({}))
        throw new Error((j as { error?: string }).error ?? `Serial lookup failed (${lookupRes.status})`)
      }
      const serial: { status: string; product?: { sku: string }; grade?: { id: string } } = await lookupRes.json()
      if (serial.status !== 'IN_STOCK') throw new Error(`Serial "${sn.trim()}" is not in stock (status: ${serial.status})`)
      if (!serial.product?.sku) throw new Error(`Serial "${sn.trim()}" has no associated SKU`)
      const matchParams = new URLSearchParams({ sku: serial.product.sku, accountId })
      if (serial.grade?.id) matchParams.set('gradeId', serial.grade.id)
      const matchRes = await fetch(`/api/orders/match-by-sku?${matchParams}`)
      if (!matchRes.ok) {
        const j = await matchRes.json().catch(() => ({}))
        throw new Error((j as { error?: string }).error ?? `Order match failed (${matchRes.status})`)
      }
      const { match } = await matchRes.json()
      if (!match) throw new Error(`No awaiting order found for SKU "${serial.product.sku}"`)
      setShipByItem({ order: match, serialNumber: sn.trim(), serialSku: serial.product.sku })
      setScanInput('')
    } catch (e) {
      setScanError(e instanceof Error ? e.message : 'Scan failed')
    } finally { setScanLoading(false) }
  }

  async function runOnOrder(o: Order, fn: () => Promise<void>) {
    setBusyId(o.id)
    try { await fn(); setMenuOrder(null); refresh() }
    catch (e) { alert(e instanceof Error ? e.message : 'Action failed') }
    finally { setBusyId(null) }
  }

  async function handleUnprocess(order: Order) {
    if (!confirm(`Unprocess order ${orderLabel(order)}? This will release the reserved inventory.`)) return
    await runOnOrder(order, async () => { await apiPost(`/api/orders/${order.id}/unprocess`, {}) })
  }
  async function handleCancel(order: Order) {
    const reserved = order.workflowStatus === 'PROCESSING' || order.workflowStatus === 'AWAITING_VERIFICATION'
    if (!confirm(reserved
      ? `Cancel order ${orderLabel(order)}? This will release the reserved inventory and cannot be undone.`
      : `Cancel order ${orderLabel(order)}? This cannot be undone.`)) return
    await runOnOrder(order, async () => { await apiPost(`/api/orders/${order.id}/cancel`, {}) })
  }
  async function handleReinstate(order: Order) {
    if (!confirm(`Reinstate order ${orderLabel(order)}? It will move back to Pending.`)) return
    await runOnOrder(order, async () => { await apiPost(`/api/orders/${order.id}/reinstate`, {}) })
  }
  async function confirmBm(order: Order) {
    setBusyId(order.id)
    try {
      const res = await fetch(`/api/orders/${order.id}/confirm-backmarket`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) { alert(`Confirm failed: ${data.error}`); return }
      setOrders(prev => prev.map(o => o.id === order.id ? { ...o, orderStatus: 'Accepted' } : o))
      setMenuOrder(null)
    } catch (e) { alert(e instanceof Error ? e.message : 'Confirm failed') }
    finally { setBusyId(null) }
  }
  async function handlePrintLabel(orderId: string) {
    if (!(await confirmReprint(orderId))) return
    try {
      const res = await fetch(`/api/orders/${orderId}/label`)
      if (!res.ok) { alert('No label found for this order'); return }
      const data = await res.json() as { labelData: string; labelFormat: string }
      downloadLabelData(data.labelData, data.labelFormat, `label-${orderId}`)
    } catch { alert('Failed to fetch label') }
  }
  async function printWholesaleLabel(orderId: string) {
    if (!(await confirmReprint(orderId))) return
    const toastId = toast.loading('Fetching shipping label…')
    try {
      const res = await fetch(`/api/wholesale/orders/${orderId}/shipping-label/print`)
      const data = await res.json()
      if (!res.ok || !data.labelData) { toast.error(data.error ?? 'Could not load labels', { id: toastId }); return }
      const blob = new Blob([Uint8Array.from(atob(data.labelData), c => c.charCodeAt(0))], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const win = window.open(url, '_blank')
      if (!win) toast.error('Pop-up blocked — allow pop-ups and try again', { id: toastId })
      else { toast.success(`Opened ${data.count} label${data.count !== 1 ? 's' : ''}`, { id: toastId }); setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    } catch { toast.error('Failed to open label', { id: toastId }) }
  }
  async function handleVoidLabel(order: Order) {
    const shipped = order.workflowStatus === 'SHIPPED'
    if (!confirm(shipped
      ? `Void the label for shipped order ${order.amazonOrderId}?\n\nThis will undo serial assignments, restore serials to IN_STOCK, and move the order back to Unshipped.`
      : `Void the shipping label for order ${order.amazonOrderId}?\n\nThe order will move back to Unshipped so you can create a new label.`)) return
    setBusyId(order.id)
    try {
      const res = await fetch(`/api/orders/${order.id}/void-label`, { method: 'POST' })
      const data = await res.json() as { error?: string }
      if (!res.ok) { alert(`Void failed: ${data.error}`); return }
      setVoidMsg(`Label voided for order ${order.amazonOrderId} — order moved back to Unshipped.`)
      setTimeout(() => setVoidMsg(null), 5000)
      setMenuOrder(null); refresh()
    } catch { alert('Failed to void label') }
    finally { setBusyId(null) }
  }
  async function ssPull(order: Order) {
    setBusyId(order.id)
    try {
      const res = await fetch(`/api/orders/${order.id}/ss-pull`, { method: 'POST' })
      const data = await res.json()
      if (data.found) {
        setOrders(prev => prev.map(o => o.id === order.id ? { ...o, ssOrderId: data.ssOrderId } : o))
        toast.success('Pulled from ShipStation')
      } else toast.error(data.error ?? 'Not found in ShipStation')
    } catch { toast.error('ShipStation pull failed') }
    finally { setBusyId(null) }
  }
  async function saveWeightDims(order: Order, text: string) {
    const trimmed = text.trim()
    if ((order.weightDimsText ?? '') === trimmed) return
    setSavingWeightId(order.id)
    try {
      const res = await apiPost<{ weightDimsText: string | null; weightDimsEnteredAt: string | null }>(`/api/orders/${order.id}/weight-dims`, { text: trimmed })
      setOrders(prev => prev.map(o => o.id === order.id ? { ...o, weightDimsText: res.weightDimsText, weightDimsEnteredAt: res.weightDimsEnteredAt } : o))
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to save weight & dims') }
    finally { setSavingWeightId(null) }
  }
  async function clearWeightDims(order: Order) {
    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, weightDimsRequested: false } : o))
    try { await apiPost('/api/orders/weight-dims-request', { orderIds: [order.id], requested: false }) }
    catch { refresh() }
  }
  async function clearPleaseSerialize(order: Order) {
    setOrders(prev => prev.map(o => o.id === order.id ? { ...o, pleaseSerialize: false } : o))
    try { await apiPost('/api/orders/please-serialize', { orderIds: [order.id], requested: false }) }
    catch { refresh() }
  }

  async function handleBulkCancel() {
    const ids = Array.from(selected).filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.orderSource !== 'wholesale' && (o.workflowStatus === 'PENDING' || o.workflowStatus === 'PROCESSING')
    })
    if (ids.length === 0) return
    const hasProcessed = ids.some(id => orders.find(x => x.id === id)?.workflowStatus === 'PROCESSING')
    if (!confirm(hasProcessed
      ? `Cancel ${ids.length} order${ids.length !== 1 ? 's' : ''}? This will release reserved inventory and cannot be undone.`
      : `Cancel ${ids.length} order${ids.length !== 1 ? 's' : ''}? This cannot be undone.`)) return
    setBulkCancelling(true); setBulkCancelResult(null)
    try {
      const data = await apiPost<{ succeeded: number; results: { orderId: string; success: boolean; error?: string }[] }>('/api/orders/bulk-cancel', { orderIds: ids })
      const errors = data.results.filter(r => !r.success).map(r => {
        const o = orders.find(x => x.id === r.orderId)
        return `${o ? orderLabel(o) : r.orderId}: ${r.error}`
      })
      setBulkCancelResult({ cancelled: data.succeeded, total: ids.length, errors })
      setSelected(new Set()); refresh()
    } catch (e) { alert(e instanceof Error ? e.message : 'Bulk cancel failed') }
    finally { setBulkCancelling(false) }
  }

  async function handleBulkProcess() {
    const ids = Array.from(selected).filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.orderSource !== 'wholesale' && o.workflowStatus === 'PENDING'
    })
    if (ids.length === 0) return
    setBulkProcessing(true)
    try {
      const results = await Promise.all(ids.map(orderId =>
        fetch(`/api/orders/${orderId}/inventory`).then(r => r.json() as Promise<OrderInventoryData>)
          .then(data => ({ orderId, data })).catch(() => ({ orderId, data: null })),
      ))
      const inventories: BulkOrderInventory[] = results.filter(r => r.data).map(r => {
        const data = r.data!
        const order = orders.find(o => o.id === r.orderId)
        const allFG = data.items.every(item => {
          if (!item.productId) return false
          return item.locations.some(l => l.isFinishedGoods && l.qty >= item.quantityOrdered && (item.gradeId ? l.gradeId === item.gradeId : true))
        })
        const asinMap: Record<string, string | null> = {}
        for (const item of data.items) asinMap[item.orderItemId] = order?.items.find(oi => oi.id === item.orderItemId)?.asin ?? null
        return { orderId: r.orderId, amazonOrderId: order?.amazonOrderId ?? r.orderId, items: data.items, asinMap, allFG }
      })
      if (inventories.length) setBulkInventories(inventories)
    } finally { setBulkProcessing(false) }
  }

  async function requestWeightDims() {
    const ids = Array.from(selected).filter(id => {
      const o = orders.find(x => x.id === id) ?? wholesaleOrders.find(x => x.id === id)
      return o && o.workflowStatus !== 'SHIPPED' && o.workflowStatus !== 'CANCELLED'
    })
    if (!ids.length) return
    setRequestingWeight(true)
    try {
      await apiPost('/api/orders/weight-dims-request', { orderIds: ids, requested: true })
      const now = new Date().toISOString()
      setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, weightDimsRequested: true, weightDimsRequestedAt: now } : o))
      setSelected(new Set())
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to request weight & dims') }
    finally { setRequestingWeight(false) }
  }
  async function requestPleaseSerialize() {
    const ids = Array.from(selected).filter(id => {
      const o = orders.find(x => x.id === id)
      return o && o.workflowStatus !== 'SHIPPED' && o.workflowStatus !== 'CANCELLED'
    })
    if (!ids.length) return
    setRequestingSerialize(true)
    try {
      await apiPost('/api/orders/please-serialize', { orderIds: ids, requested: true })
      const now = new Date().toISOString()
      setOrders(prev => prev.map(o => ids.includes(o.id) ? { ...o, pleaseSerialize: true, pleaseSerializeAt: now } : o))
      setSelected(new Set())
    } catch (e) { alert(e instanceof Error ? e.message : 'Failed to mark please serialize') }
    finally { setRequestingSerialize(false) }
  }

  function patchRate(orderId: string, evt: Record<string, unknown>) {
    setOrders(prev => prev.map(o => o.id !== orderId ? o : {
      ...o,
      presetRateAmount: evt.rateAmount != null ? String(evt.rateAmount) : null,
      presetRateCarrier: (evt.rateCarrier as string | null) ?? null,
      presetRateService: (evt.rateService as string | null) ?? null,
      presetRateId: (evt.rateId as string | null) ?? null,
      presetRateError: (evt.error as string | null) ?? null,
      presetRateCheckedAt: new Date().toISOString(),
    }))
    setRatingIds(prev => { const n = new Set(prev); n.delete(orderId); return n })
  }

  async function applyPreset() {
    if (!selectedPresetId || selected.size === 0 || !accountId) return
    const ids = Array.from(selected)
    setApplyingPreset(true); setApplyPresetResult(null); setRatingIds(new Set(ids))
    try {
      const res = await fetch('/api/orders/apply-preset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId: selectedPresetId, orderIds: ids, accountId, shipDate: presetShipDate }),
      })
      await readSse(res, evt => {
        if (evt.type === 'rate' && typeof evt.orderId === 'string') patchRate(evt.orderId, evt)
        if (evt.type === 'done') setApplyPresetResult({ applied: Number(evt.applied ?? 0), total: Number(evt.total ?? ids.length), errors: (evt.errors as { amazonOrderId: string; error: string }[]) ?? [] })
      })
    } catch (e) {
      setApplyPresetResult({ applied: 0, total: ids.length, errors: [{ amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally { setApplyingPreset(false); setRatingIds(new Set()) }
  }

  async function applyPackagePreset() {
    if (!selectedPackagePresetId || selected.size === 0 || !accountId) return
    const ids = Array.from(selected)
    setApplyingPackagePreset(true); setApplyPkgResult(null); setRatingIds(new Set(ids))
    try {
      const res = await fetch('/api/orders/apply-package-preset', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ presetId: selectedPackagePresetId, orderIds: ids, accountId, shipDate: presetShipDate }),
      })
      await readSse(res, evt => {
        if (evt.type === 'rate' && typeof evt.orderId === 'string') patchRate(evt.orderId, evt)
        if (evt.type === 'done') setApplyPkgResult({ applied: Number(evt.applied ?? 0), total: Number(evt.total ?? ids.length), errors: (evt.errors as { amazonOrderId: string; error: string }[]) ?? [] })
      })
    } catch (e) {
      setApplyPkgResult({ applied: 0, total: ids.length, errors: [{ amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally { setApplyingPackagePreset(false); setRatingIds(new Set()) }
  }

  async function applyDefaultPackagePresets() {
    if (selected.size === 0 || !accountId) return
    const ids = Array.from(selected)
    setApplyingDefaults(true); setApplyDefaultResult(null)
    try {
      const res = await fetch('/api/orders/apply-default-package-presets', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: ids, accountId }),
      })
      await readSse(res, evt => {
        if (evt.type === 'applied' && typeof evt.orderId === 'string') {
          setOrders(prev => prev.map(o => o.id !== evt.orderId ? o : {
            ...o,
            appliedPackagePresetId: (evt.presetId as string | null) ?? null,
            appliedPackagePreset: evt.presetId && evt.presetName ? { id: String(evt.presetId), name: String(evt.presetName) } : o.appliedPackagePreset,
          }))
        }
        if (evt.type === 'done') setApplyDefaultResult({ applied: Number(evt.applied ?? 0), total: Number(evt.total ?? ids.length), skipped: Number(evt.skipped ?? 0), errors: (evt.errors as { amazonOrderId: string; error: string }[]) ?? [] })
      })
    } catch (e) {
      setApplyDefaultResult({ applied: 0, total: ids.length, skipped: 0, errors: [{ amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally { setApplyingDefaults(false) }
  }

  async function rateShopApplied() {
    if (selected.size === 0 || !accountId) return
    const ids = Array.from(selected)
    setRateShopping(true); setRateShopResult(null); setRatingIds(new Set(ids))
    try {
      const res = await fetch('/api/orders/rate-shop-applied-presets', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderIds: ids, accountId, shipDate: presetShipDate, fedexDirectOnly, carrierFilter: bulkCarrier }),
      })
      await readSse(res, evt => {
        if (evt.type === 'rate' && typeof evt.orderId === 'string') patchRate(evt.orderId, evt)
        if (evt.type === 'done') setRateShopResult({ applied: Number(evt.applied ?? 0), total: Number(evt.total ?? ids.length), skipped: Number(evt.skipped ?? 0), errors: (evt.errors as { amazonOrderId: string; error: string }[]) ?? [] })
      })
    } catch (e) {
      setRateShopResult({ applied: 0, total: ids.length, skipped: 0, errors: [{ amazonOrderId: '', error: e instanceof Error ? e.message : 'Failed' }] })
    } finally { setRateShopping(false); setRatingIds(new Set()) }
  }

  async function applyBmRules() {
    const ids = Array.from(selected)
    if (!ids.length) return
    setApplyingBmRules(true); setRatingIds(new Set(ids))
    const toastId = toast.loading(`Applying BM shipping rules… (0/${ids.length})`)
    let applied = 0, skipped = 0, done = 0
    try {
      const res = await fetch('/api/orders/apply-shipping-rules', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderIds: ids }),
      })
      await readSse(res, evt => {
        if (evt.type === 'rate' && typeof evt.orderId === 'string') {
          done++
          if (evt.applied) applied++; else skipped++
          setOrders(prev => prev.map(o => o.id !== evt.orderId ? o : {
            ...o,
            presetRateAmount: evt.rateAmount != null ? String(evt.rateAmount) : null,
            presetRateCarrier: (evt.rateCarrier as string | null) ?? null,
            presetRateService: (evt.rateService as string | null) ?? null,
            presetRateId: (evt.rateId as string | null) ?? null,
            presetRateError: evt.applied ? null : ((evt.error as string | null) ?? null),
            presetRateCheckedAt: new Date().toISOString(),
          }))
          setRatingIds(prev => { const n = new Set(prev); n.delete(String(evt.orderId)); return n })
          toast.loading(`Applying BM shipping rules… (${done}/${ids.length})`, { id: toastId })
        }
      })
      toast.success(`${applied}/${ids.length} rated · ${skipped} skipped (no rule matched)`, { id: toastId })
      setSelected(new Set())
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to apply rules', { id: toastId }) }
    finally { setApplyingBmRules(false); setRatingIds(new Set()) }
  }

  const sortLabel = SORTS.find(s => s.key === sortBy)?.label ?? sortBy

  return (
    <div className="min-h-[100dvh] bg-gray-50 pb-[calc(env(safe-area-inset-bottom)+88px)]">
      <MobileHeader
        title="Fulfillment"
        subtitle={tabCounts ? `${tabCounts.shippedToday} shipped today` : undefined}
        right={
          <>
            <HeaderButton label="Refresh orders" onClick={refresh}><RefreshCw size={20} /></HeaderButton>
            <HeaderButton label="Fulfillment tools" onClick={() => setToolsOpen(true)}><Settings size={20} /></HeaderButton>
          </>
        }
      >
        <HeaderSearch value={searchInput} onChange={setSearchInput} placeholder="Order ID, SKU, or tracking…" />
        <div className="flex flex-wrap gap-1.5 px-3 pb-2.5">
          {(Object.keys(TAB_LABEL) as ActiveTab[]).map(t => {
            const count = t === 'pending' ? tabCounts?.pending : t === 'unshipped' ? tabCounts?.unshipped : t === 'awaiting' ? tabCounts?.awaiting : t === 'batches' ? (activeBatchCount || undefined) : undefined
            return (
              <button key={t} type="button" onClick={() => setTab(t)}
                className={clsx('h-9 px-3 rounded-full text-[13px] font-semibold', tab === t ? 'bg-white text-amazon-blue' : 'bg-white/15 text-white')}>
                {TAB_LABEL[t]}{count ? ` ${count}` : ''}
              </button>
            )
          })}
        </div>
      </MobileHeader>

      {dueCount > 0 && (
        <div className="flex items-center gap-2 px-3 py-2 bg-red-50 border-b border-red-200 text-sm font-semibold text-red-700">
          <AlertCircle size={16} /> {dueCount} order{dueCount !== 1 ? 's' : ''} due out by today
        </div>
      )}

      <div className="bg-white border-b border-gray-200 px-3 py-2.5 space-y-2">
        {accounts.length > 1 && (
          <select value={accountId} onChange={e => setAccountId(e.target.value)} className={selectCls}>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.marketplaceName || a.sellerId || a.id.slice(0, 6)}</option>)}
          </select>
        )}
        <div className="flex flex-wrap gap-2">
          <Chip active={filterCount > 0} onClick={() => setFiltersOpen(true)}><SlidersHorizontal size={14} /> Filters{filterCount ? ` · ${filterCount}` : ''}</Chip>
          <Chip active={sortBy !== 'purchaseDate' || sortDir !== 'desc'} onClick={() => setSortOpen(true)}>{sortLabel} {sortDir === 'asc' ? '↑' : '↓'}</Chip>
          <Chip active={prime} onClick={() => setPrime(v => !v)}>Prime</Chip>
          <Chip active={multiQty} onClick={() => setMultiQty(v => !v)}><Layers size={14} /> Multi-Qty</Chip>
          {(tab === 'pending' || tab === 'unshipped' || tab === 'awaiting') && (
            <Chip active={dueToday} onClick={() => setDueToday(v => !v)} className={dueToday ? '!bg-red-600 !border-red-600 !text-white' : ''}><Clock size={14} /> Ship by today</Chip>
          )}
        </div>
        {tab === 'awaiting' && (
          <div className="relative">
            <ScanLine size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-purple-500" />
            <input value={scanInput} onChange={e => setScanInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') handleScanSerial(scanInput) }}
              disabled={scanLoading || !accountId} placeholder="Scan serial to ship…"
              autoCapitalize="characters" autoCorrect="off"
              className={inputCls + ' pl-9 font-mono'} />
            {scanLoading && <Loader2 size={16} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-purple-500" />}
          </div>
        )}
        {tab !== 'batches' && displayOrders.length > 0 && (
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-gray-500">{displayOrders.length} shown{pagination.total ? ` · ${pagination.total} marketplace` : ''}</span>
            <button type="button" onClick={toggleSelectAll} className="h-11 px-2 text-sm font-semibold text-amazon-blue">{allVisibleSelected ? 'Deselect all' : 'Select all'}</button>
          </div>
        )}
      </div>

      {(lastSync.amazon || lastSync.backmarket) && (
        <div className="px-3 py-1.5 text-[11px] text-gray-500 border-b bg-gray-50">
          {lastSync.amazon && <div>Amazon sync {new Date(lastSync.amazon.completedAt).toLocaleString()} · {lastSync.amazon.totalSynced}</div>}
          {lastSync.backmarket && <div>Back Market sync {new Date(lastSync.backmarket.completedAt).toLocaleString()} · {lastSync.backmarket.totalSynced}</div>}
        </div>
      )}

      {showSyncBar && (
        <div className="px-3 py-2 border-b bg-gray-50 space-y-1.5">
          {syncStatus && <SyncProgressRow label="Amazon" job={syncStatus} color="blue" />}
          {bmSyncStatus && <SyncProgressRow label="BM" job={bmSyncStatus} color="teal" />}
          {ssEnriching && <SyncProgressRow label="SS" job={null} color="purple" indeterminateText={ssProgress || 'Linking ShipStation orders…'} />}
          {!syncing && !ssEnriching && ssEnrichResult && <SyncProgressRow label="SS" job={null} color="purple" completedText={`${ssEnrichResult.enriched} linked, ${ssEnrichResult.addresses} addresses`} />}
          {syncing && !syncStatus && !bmSyncStatus && <SyncProgressRow label="Sync" job={null} color="blue" indeterminateText="Starting sync…" />}
        </div>
      )}

      <div className="px-3 pt-3 space-y-2">
        {accountsError && <ErrorNote msg={accountsError} />}
        {syncError && <ErrorNote msg={`Sync failed: ${syncError}`} onClose={() => setSyncError(null)} />}
        {fetchError && <ErrorNote msg={`Load failed: ${fetchError}`} onClose={() => setFetchError(null)} />}
        {cancelCheckError && <ErrorNote msg={`Cancellation check failed: ${cancelCheckError}`} onClose={() => setCancelCheckError(null)} />}
        {scanError && <ErrorNote msg={scanError} onClose={() => setScanError(null)} />}
        {voidMsg && <SuccessNote msg={voidMsg} onClose={() => setVoidMsg(null)} />}
        {cancelFlagged && (
          <WarnNote>
            {cancelFlagged.length > 0
              ? `${cancelFlagged.length} buyer cancellation request${cancelFlagged.length !== 1 ? 's' : ''} found (${cancelCheckedCount} checked).`
              : `No buyer cancellation requests found (${cancelCheckedCount} checked).`}
          </WarnNote>
        )}
        {applyPresetResult && <ResultNote title={`${applyPresetResult.applied} of ${applyPresetResult.total} rated`} errors={applyPresetResult.errors} onClose={() => setApplyPresetResult(null)} />}
        {applyPkgResult && <ResultNote title={`Rate shop: ${applyPkgResult.applied} of ${applyPkgResult.total} rated`} errors={applyPkgResult.errors} onClose={() => setApplyPkgResult(null)} />}
        {applyDefaultResult && <ResultNote title={`Default presets: ${applyDefaultResult.applied} of ${applyDefaultResult.total} assigned${applyDefaultResult.skipped ? ` (${applyDefaultResult.skipped} skipped)` : ''}`} errors={applyDefaultResult.errors} onClose={() => setApplyDefaultResult(null)} />}
        {rateShopResult && <ResultNote title={`Rate shop: ${rateShopResult.applied} of ${rateShopResult.total} rated${rateShopResult.skipped ? ` (${rateShopResult.skipped} skipped)` : ''}`} errors={rateShopResult.errors} onClose={() => setRateShopResult(null)} />}
        {bulkCancelResult && <ResultNote title={`${bulkCancelResult.cancelled} of ${bulkCancelResult.total} cancelled`} errors={bulkCancelResult.errors.map(e => ({ amazonOrderId: '', error: e }))} onClose={() => setBulkCancelResult(null)} />}
        {activeBatchId && !showBatchConfirm && (
          <button type="button" onClick={() => setShowBatchConfirm(true)} className="w-full flex items-center gap-2 rounded-xl bg-indigo-50 border border-indigo-200 px-3 py-3 text-sm text-indigo-800">
            <Loader2 size={16} className="animate-spin" /> Label batch in progress — tap to view
          </button>
        )}
      </div>

      {tab === 'batches' ? (
        <div className="fulfillment-batches"><ShippingBatchesView onActiveCount={setActiveBatchCount} /></div>
      ) : (
        <div className="px-3 pt-3 space-y-2.5">
          {loading ? (
            <div className="py-16 text-center text-sm text-gray-400"><Loader2 size={22} className="mx-auto animate-spin mb-2" />Loading orders…</div>
          ) : displayOrders.length === 0 ? (
            <div className="py-16 text-center">
              <Package size={36} className="mx-auto text-gray-300 mb-3" />
              <p className="text-sm font-medium text-gray-500">No orders on this tab</p>
            </div>
          ) : displayOrders.map(order => (
            <OrderCard
              key={order.id}
              order={order}
              tab={tab}
              selected={selected.has(order.id)}
              rating={ratingIds.has(order.id)}
              retrieving={retrievingLabelIds.has(order.amazonOrderId)}
              tracking={trackingMap[order.label?.trackingNumber ?? order.shipTracking ?? '']}
              trackingLoading={trackingLoading.has(order.label?.trackingNumber ?? order.shipTracking ?? '')}
              savingWeight={savingWeightId === order.id}
              onToggle={() => toggleSelect(order.id)}
              onOpen={() => setMenuOrder(order)}
              onSaveWeight={text => saveWeightDims(order, text)}
              onClearWeight={() => clearWeightDims(order)}
              onClearSerialize={() => clearPleaseSerialize(order)}
              onSsPull={() => ssPull(order)}
            />
          ))}
          {channel !== 'wholesale' && (
            <Pager page={pagination.page || page} totalPages={pagination.totalPages} onPage={setPage}
              rangeText={pagination.total ? `${pagination.total} marketplace orders` : undefined} />
          )}
          {channel !== 'wholesale' && (
            <label className="flex items-center justify-center gap-2 pb-4 text-sm text-gray-500">
              Rows
              <select value={pageSize} onChange={e => setPageSize(Number(e.target.value))} className="h-11 rounded-xl border border-gray-300 px-3 text-base bg-white">
                {[25, 50, 100, 200, 500].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
        </div>
      )}

      {selected.size > 0 && !bulkOpen && !menuOrder && (
        <div className="fixed bottom-0 inset-x-0 z-30 bg-white border-t border-gray-200 px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+12px)] flex items-center gap-2 shadow-[0_-2px_10px_rgba(0,0,0,0.08)]">
          <span className="text-sm font-semibold text-gray-800">{selected.size} selected</span>
          <button type="button" onClick={() => setSelected(new Set())} className="h-11 px-2 text-sm text-gray-500">Clear</button>
          <Btn tone="primary" className="ml-auto" onClick={() => setBulkOpen(true)}>Bulk actions</Btn>
        </div>
      )}

      {filtersOpen && (
        <MSheet title="Filters" onClose={() => setFiltersOpen(false)} footer={<Btn tone="primary" className="w-full" onClick={() => setFiltersOpen(false)}>Show orders</Btn>}>
          <div className="p-4 space-y-4">
            <Field label="Channel">
              <div className="flex flex-wrap gap-2">
                {([['all', 'All'], ['amazon', 'Amazon'], ['backmarket', 'Back Market'], ['wholesale', 'Wholesale'], ['accessorial', 'Accessorial']] as const).map(([k, label]) => (
                  <Chip key={k} active={channel === k} onClick={() => setChannel(k)}>{label}</Chip>
                ))}
              </div>
            </Field>
            <Field label="Package preset">
              <select value={filterPkg} onChange={e => setFilterPkg(e.target.value as typeof filterPkg)} className={selectCls}>
                <option value="all">All orders</option>
                <option value="assigned">Has package preset</option>
                <option value="unassigned">No package preset</option>
              </select>
            </Field>
          </div>
        </MSheet>
      )}

      {sortOpen && (
        <MSheet title="Sort" onClose={() => setSortOpen(false)}>
          <div className="p-3 space-y-1">
            {SORTS.map(s => (
              <button key={s.key} type="button" onClick={() => {
                if (sortBy === s.key) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
                else { setSortBy(s.key); setSortDir(s.key === 'purchaseDate' ? 'desc' : 'asc') }
                setSortOpen(false)
              }} className={clsx('w-full min-h-[48px] px-3 rounded-xl text-left text-sm font-semibold', sortBy === s.key ? 'bg-amazon-blue text-white' : 'bg-gray-50 text-gray-800')}>
                {s.label}{sortBy === s.key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
              </button>
            ))}
          </div>
        </MSheet>
      )}

      {toolsOpen && (
        <MSheet title="Fulfillment tools" onClose={() => setToolsOpen(false)} full>
          <div className="p-4 space-y-3">
            <Field label="Sync source">
              <select value={syncSource} onChange={e => setSyncSource(e.target.value as typeof syncSource)} className={selectCls}>
                <option value="all">All</option>
                <option value="amazon">Amazon</option>
                <option value="backmarket">Back Market</option>
              </select>
            </Field>
            <Btn tone="primary" className="w-full" busy={syncing} disabled={syncing || !accountId} onClick={startSync}><Package size={16} /> Sync orders</Btn>
            {syncing && <Btn tone="dangerOutline" className="w-full" onClick={resetSync}><XCircle size={16} /> Reset stuck sync</Btn>}
            <Btn className="w-full" busy={checkingCancels} disabled={checkingCancels || !accountId} onClick={checkCancellations}>
              <AlertTriangle size={16} /> {checkingCancels ? (cancelProgress ?? 'Checking…') : `Check cancels${cancelFlagged?.length ? ` (${cancelFlagged.length})` : ''}`}
            </Btn>
            <Btn className="w-full" busy={ssEnriching} disabled={ssEnriching || !accountId || !ssAccount} onClick={checkShipStationSync}>
              <Link2 size={16} /> SS Sync{selected.size > 0 ? ` (${selected.size})` : ''}
            </Btn>
            <Btn className="w-full" busy={refreshingSS} disabled={refreshingSS || !ssAccount} onClick={refreshShipStation}><RefreshCw size={16} /> Refresh ShipStation</Btn>
            {isAdmin && (
              <button type="button" onClick={() => { setToolsOpen(false); setShowAutoProcessModal(true) }}
                aria-label={`Auto Process ${autoProcessOn ? 'ON' : 'OFF'} — settings`}
                className={clsx('w-full min-h-[44px] flex items-center justify-center gap-2 rounded-xl border text-sm font-semibold transition-colors',
                  autoProcessOn
                    ? 'border-amber-500 bg-amber-500 text-white active:bg-amber-600'
                    : 'border-gray-300 bg-white text-gray-700 active:border-amber-400 active:text-amber-700')}>
                <Zap size={16} className={autoProcessOn ? 'fill-white' : ''} /> Auto Process {autoProcessOn ? 'ON' : 'OFF'}
              </button>
            )}
            {(isAdmin || autoProcessOn || autoProcessActivity?.active) && (
              <AutoProcessActivityStatus activity={autoProcessActivity} variant="mobile" />
            )}
            <label className="flex items-center justify-between min-h-[44px] rounded-xl border border-gray-200 px-3">
              <span className="text-sm font-semibold text-gray-700">Auto-refresh ShipStation</span>
              <input type="checkbox" checked={autoRefreshSS} disabled={!ssAccount} onChange={e => {
                setAutoRefreshSS(e.target.checked)
                try { localStorage.setItem('ssAutoRefresh', e.target.checked ? '1' : '0') } catch { /* */ }
              }} className="w-5 h-5" />
            </label>
            <Field label="Auto-refresh interval">
              <select value={autoRefreshMin} disabled={!ssAccount || !autoRefreshSS} onChange={e => {
                const v = Number(e.target.value); setAutoRefreshMin(v)
                try { localStorage.setItem('ssAutoRefreshMin', String(v)) } catch { /* */ }
              }} className={selectCls}>
                {[5, 10, 15, 30, 60].map(m => <option key={m} value={m}>Every {m} minutes</option>)}
              </select>
            </Field>
            {autoProcessOn && (
              <p className="flex items-start gap-1.5 text-[12px] leading-snug text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                <Zap size={13} className="mt-0.5 shrink-0 fill-amber-300" />
                <span>Auto refresh overridden by Auto Process{autoRefreshSS ? ` (saved: every ${autoRefreshMin}m — resumes when it turns off)` : ''}</span>
              </p>
            )}
            {lastSSRefresh && <p className="text-[12px] text-gray-500">Last ShipStation refresh {new Date(lastSSRefresh).toLocaleString()}</p>}
            <Btn className="w-full" onClick={() => { setToolsOpen(false); setNoriOpen(true) }}><Leaf size={16} /> Nori actions</Btn>
            {ssAccount ? (
              <a href="/shipstation" className="flex items-center justify-center gap-2 h-11 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">
                <CheckCircle2 size={16} className="text-green-600" /> {ssAccount.name} settings
              </a>
            ) : (
              <Btn className="w-full" onClick={() => { setToolsOpen(false); setShowConnectSS(true) }}><Link2 size={16} /> Connect ShipStation</Btn>
            )}
            <a href="https://sellercentral.amazon.com/carrier-preferences/main" target="_blank" rel="noopener noreferrer"
              className="flex items-center justify-center gap-2 h-11 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">
              <ExternalLink size={16} /> Amazon carrier accounts
            </a>
            <Btn className="w-full" onClick={() => { setToolsOpen(false); setShowPackagePresetModal(true) }}><Package size={16} /> Manage package presets</Btn>
            <Btn className="w-full" onClick={() => { setToolsOpen(false); setShowPresetModal(true) }}><Truck size={16} /> Manage shipping presets</Btn>
            <Btn className="w-full" onClick={() => { setToolsOpen(false); setShowBatchHistory(true) }}><History size={16} /> Label batch history</Btn>
          </div>
        </MSheet>
      )}

      {noriOpen && (
        <MSheet title="Nori" onClose={() => setNoriOpen(false)} full>
          <div className="p-3"><NoriControlPanel /></div>
        </MSheet>
      )}

      {bulkOpen && (
        <MSheet title={`Bulk actions · ${selected.size}`} onClose={() => setBulkOpen(false)} full>
          <div className="p-4 space-y-3">
            {(tab === 'pending' || tab === 'unshipped') && (
              <>
                <p className="text-[12px] font-semibold uppercase tracking-wide text-gray-400">Package presets</p>
                <Btn className="w-full" busy={applyingDefaults} disabled={applyingDefaults || !accountId} onClick={applyDefaultPackagePresets}><Package size={16} /> Apply default presets</Btn>
                <label className="flex items-center gap-2 min-h-[44px] text-sm text-gray-700">
                  <input type="checkbox" checked={fedexDirectOnly} onChange={e => setFedexDirectOnly(e.target.checked)} className="w-5 h-5" /> FedEx Direct only
                </label>
                <Field label="Carrier restriction">
                  <select value={bulkCarrier} onChange={e => setBulkCarrier(e.target.value as typeof bulkCarrier)} className={selectCls}>
                    <option value="all">All carriers</option>
                    <option value="ups">UPS only</option>
                    <option value="fedex">FedEx only</option>
                  </select>
                </Field>
                <Btn tone="primary" className="w-full" busy={rateShopping} disabled={rateShopping || !accountId} onClick={rateShopApplied}><Truck size={16} /> Rate shop applied presets</Btn>
                <Btn className="w-full" busy={applyingBmRules} disabled={applyingBmRules || !selectedAllBackmarket} onClick={applyBmRules}><Truck size={16} /> Apply BM rules</Btn>
                <Field label="Package preset + rate shop">
                  <select value={selectedPackagePresetId} onChange={e => setSelectedPackagePresetId(e.target.value)} className={selectCls}>
                    <option value="">Choose package preset</option>
                    {packagePresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
                <Btn className="w-full" busy={applyingPackagePreset} disabled={applyingPackagePreset || !selectedPackagePresetId} onClick={applyPackagePreset}>Rate shop with package preset</Btn>
                <Field label="Shipping preset">
                  <select value={selectedPresetId} onChange={e => setSelectedPresetId(e.target.value)} className={selectCls}>
                    <option value="">Choose shipping preset</option>
                    {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </Field>
                <Field label="Ship date">
                  <input type="date" value={presetShipDate} min={new Date().toISOString().slice(0, 10)} onChange={e => setPresetShipDate(e.target.value)} className={inputCls} />
                </Field>
                <Btn className="w-full" busy={applyingPreset} disabled={applyingPreset || !selectedPresetId} onClick={applyPreset}>Apply shipping preset</Btn>
              </>
            )}
            {tab === 'pending' && <Btn tone="primary" className="w-full" busy={bulkProcessing} onClick={handleBulkProcess}><CheckCircle2 size={16} /> Process selected</Btn>}
            {(tab === 'pending' || tab === 'unshipped') && (
              <>
                <Btn tone="danger" className="w-full" busy={bulkCancelling} onClick={handleBulkCancel}><XCircle size={16} /> Cancel selected</Btn>
                <Btn className="w-full" busy={requestingWeight} onClick={requestWeightDims}><Scale size={16} /> Request weight & dims</Btn>
                <Btn className="w-full" busy={requestingSerialize} onClick={requestPleaseSerialize}><ScanLine size={16} /> Please serialize</Btn>
              </>
            )}
            {tab === 'unshipped' && (
              <Btn tone="indigo" className="w-full" disabled={batchEligible.length !== selected.size} onClick={() => { setBulkOpen(false); setShowBatchConfirm(true) }}>
                <Tag size={16} /> Label batch ({batchEligible.length}/{selected.size})
              </Btn>
            )}
            <Btn className="w-full" onClick={() => { setBulkOpen(false); setShowPickList(true) }}><FileText size={16} /> Pick list</Btn>
          </div>
        </MSheet>
      )}

      {menuOrder && (
        <OrderActions
          order={menuOrder}
          tab={tab}
          busy={busyId === menuOrder.id}
          ssConnected={!!ssAccount}
          retrieving={retrievingLabelIds.has(menuOrder.amazonOrderId)}
          onClose={() => setMenuOrder(null)}
          onDetail={() => { setDetailOrder(menuOrder); setMenuOrder(null) }}
          onProcess={() => { setProcessOrder(menuOrder); setMenuOrder(null) }}
          onWsProcess={() => { setWholesaleProcessOrder(menuOrder); setMenuOrder(null) }}
          onVerify={() => { setVerifyOrder(menuOrder); setMenuOrder(null) }}
          onShip={() => { setLabelOrder(menuOrder); setMenuOrder(null) }}
          onManual={() => { setManualShipOrder(menuOrder); setMenuOrder(null) }}
          onBmManual={() => { setBmManualShipOrder(menuOrder); setMenuOrder(null) }}
          onWsSerialize={() => { setWholesaleSerializeOrder(menuOrder); setMenuOrder(null) }}
          onWsShip={() => { setWholesaleShipOrder(menuOrder); setMenuOrder(null) }}
          onUnserialize={() => { setUnserializeOrder(menuOrder); setMenuOrder(null) }}
          onLabels={() => { setUploadLabelsOrder(menuOrder); setMenuOrder(null) }}
          onPrint={() => menuOrder.orderSource === 'wholesale' ? printWholesaleLabel(menuOrder.id) : handlePrintLabel(menuOrder.id)}
          onInvoice={() => { void generateOrderInvoicePDF(menuOrder) }}
          onCancel={() => handleCancel(menuOrder)}
          onUnprocess={() => handleUnprocess(menuOrder)}
          onReinstate={() => handleReinstate(menuOrder)}
          onConfirmBm={() => confirmBm(menuOrder)}
          onVoid={() => handleVoidLabel(menuOrder)}
          onSsPull={() => ssPull(menuOrder)}
        />
      )}

      {showAutoProcessModal && isAdmin && (
        <PhoneModal>
          <AutoProcessSettingsModal
            onClose={() => { setShowAutoProcessModal(false); refreshAutoProcessStatus() }}
            onEnabledChange={onAutoProcessEnabledChange}
            activity={autoProcessActivity}
          />
        </PhoneModal>
      )}
      {detailOrder && (
        <PhoneModal>
          <OrderDetailModal order={detailOrder} onClose={() => setDetailOrder(null)}
            onOpenLabels={() => setUploadLabelsOrder(detailOrder)}
            onSkuChanged={(itemId, patch) => setOrders(prev => prev.map(o => o.id !== detailOrder.id ? o : {
              ...o, items: o.items.map(i => i.id === itemId ? { ...i, sellerSku: patch.sellerSku, ...(patch.title != null ? { title: patch.title } : {}) } : i),
            }))} />
        </PhoneModal>
      )}
      {processOrder && <PhoneModal><ProcessOrderModal order={processOrder} onClose={() => setProcessOrder(null)} onProcessed={() => { setProcessOrder(null); refresh() }} /></PhoneModal>}
      {bulkInventories && <PhoneModal><BulkProcessModal orderInventories={bulkInventories} onClose={() => setBulkInventories(null)} onProcessed={() => { setBulkInventories(null); setSelected(new Set()); refresh() }} /></PhoneModal>}
      {verifyOrder && <PhoneModal><VerifyOrderModal order={verifyOrder} onClose={() => setVerifyOrder(null)} onVerified={() => { setVerifyOrder(null); refresh() }} /></PhoneModal>}
      {uploadLabelsOrder && (
        <PhoneModal>
          <UploadLabelsModal order={uploadLabelsOrder} onClose={() => setUploadLabelsOrder(null)}
            onFinalized={() => { setUploadLabelsOrder(null); setDetailOrder(null); refresh() }}
            onUploadedChange={n => setOrders(prev => prev.map(o => o.id !== uploadLabelsOrder.id ? o : { ...o, _count: { ...o._count, labelUploads: n } }))} />
        </PhoneModal>
      )}
      {shipByItem && (
        <PhoneModal>
          <ShipByItemModal order={shipByItem.order} serialNumber={shipByItem.serialNumber} serialSku={shipByItem.serialSku}
            onClose={() => setShipByItem(null)} onComplete={() => { setShipByItem(null); refresh() }} />
        </PhoneModal>
      )}
      {wholesaleProcessOrder && <PhoneModal><WholesaleProcessModal order={wholesaleProcessOrder} onClose={() => setWholesaleProcessOrder(null)} onProcessed={() => { setWholesaleProcessOrder(null); refresh() }} /></PhoneModal>}
      {wholesaleSerializeOrder && <PhoneModal><WholesaleSerializeModal order={wholesaleSerializeOrder} onClose={() => setWholesaleSerializeOrder(null)} onSaved={() => { setWholesaleSerializeOrder(null); refresh() }} /></PhoneModal>}
      {wholesaleShipOrder && <PhoneModal><WholesaleShipModal order={wholesaleShipOrder} onClose={() => setWholesaleShipOrder(null)} onShipped={() => { setWholesaleShipOrder(null); refresh() }} /></PhoneModal>}
      {manualShipOrder && <PhoneModal><ManualShipModal order={manualShipOrder} onClose={() => setManualShipOrder(null)} onShipped={() => { setManualShipOrder(null); refresh() }} /></PhoneModal>}
      {unserializeOrder && <PhoneModal><UnserializeModal order={unserializeOrder} onClose={() => setUnserializeOrder(null)} onUnserialized={() => { setUnserializeOrder(null); refresh() }} /></PhoneModal>}
      {bmManualShipOrder && <PhoneModal><BmShipModal order={bmManualShipOrder} onClose={() => setBmManualShipOrder(null)} onShipped={() => { setBmManualShipOrder(null); refresh() }} /></PhoneModal>}
      {showConnectSS && <PhoneModal><ConnectSSModal onConnected={acct => { setSSAccount(acct); setShowConnectSS(false) }} onClose={() => setShowConnectSS(false)} /></PhoneModal>}
      {showPresetModal && <PhoneModal><PresetManagementModal onClose={() => setShowPresetModal(false)} onChange={fetchPresets} /></PhoneModal>}
      {showPackagePresetModal && <PhoneModal><PackagePresetManagementModal onClose={() => setShowPackagePresetModal(false)} onChange={fetchPackagePresets} /></PhoneModal>}
      {showBatchHistory && <PhoneModal><BatchHistoryModal onClose={() => setShowBatchHistory(false)} /></PhoneModal>}
      {showPickList && <PhoneModal><PickListModal orderIds={Array.from(selected)} showLocations={tab !== 'pending'} onClose={() => setShowPickList(false)} /></PhoneModal>}
      {showBatchConfirm && (
        <LabelBatchModal orders={orders} batchEligible={batchEligible} skippedCount={selected.size - batchEligible.length}
          existingBatchId={activeBatchId}
          onClose={() => { setShowBatchConfirm(false); setActiveBatchId(null) }}
          onBatchCreated={id => setActiveBatchId(id)}
          onBatchComplete={() => { refresh(); setSelected(new Set()); setActiveBatchId(null) }} />
      )}
      {labelOrder && (
        <>
          <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setLabelOrder(null)} />
          <div className="fulfillment-label-sheet">
            <LabelPanel order={labelOrder} ssAccount={ssAccount} onClose={() => setLabelOrder(null)} onLabelSaved={() => { setLabelOrder(null); refresh() }} />
          </div>
        </>
      )}
    </div>
  )
}

function ResultNote({ title, errors, onClose }: { title: string; errors: { amazonOrderId: string; error: string }[]; onClose: () => void }) {
  return (
    <div className={clsx('rounded-xl border px-3 py-2.5 text-sm', errors.length ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-green-50 border-green-200 text-green-800')}>
      <div className="flex items-start gap-2">
        <span className="flex-1 font-semibold">{title}</span>
        <button type="button" onClick={onClose} aria-label="Dismiss" className="w-10 h-10 -m-2 flex items-center justify-center"><X size={16} /></button>
      </div>
      {errors.map((e, i) => <p key={i} className="text-[12px] font-mono mt-1">{e.amazonOrderId ? `${e.amazonOrderId}: ` : ''}{e.error}</p>)}
    </div>
  )
}

/**
 * Phone version of the desktop Rate-column AutoProcessOrderBadge. "Auto
 * Processed" reuses the desktop badge as is. "Skipped" is a tap target (phones
 * have no hover) that toggles the stored autoProcessSkipReason below the row;
 * it sits inside the card's open button, so the tap is stopped from bubbling.
 */
function MobileAutoProcessBadge({ order: o, reasonOpen, onToggleReason }: {
  order: Order; reasonOpen: boolean; onToggleReason: () => void
}) {
  if (o.autoProcessStatus === 'AUTO_PROCESSED') {
    return <AutoProcessOrderBadge status="AUTO_PROCESSED" />
  }
  if (o.autoProcessStatus !== 'SKIPPED') return null
  const toggle = (e: React.SyntheticEvent) => { e.stopPropagation(); e.preventDefault(); onToggleReason() }
  return (
    <span role="button" tabIndex={0} aria-expanded={reasonOpen}
      aria-label="Skipped - requires manual processing. Tap to show why"
      onClick={toggle}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') toggle(e) }}
      className="-my-2 inline-flex min-h-[44px] items-center">
      <span className={clsx('inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold leading-tight',
        reasonOpen ? 'border-orange-500 bg-orange-100 text-orange-800' : 'border-orange-300 bg-orange-50 text-orange-700')}>
        <AlertTriangle size={11} className="shrink-0" /> Skipped - requires manual processing
      </span>
    </span>
  )
}

function OrderCard({ order: o, tab, selected, rating, retrieving, tracking, trackingLoading, savingWeight, onToggle, onOpen, onSaveWeight, onClearWeight, onClearSerialize, onSsPull }: {
  order: Order; tab: ActiveTab; selected: boolean; rating: boolean; retrieving: boolean
  tracking?: TrackingResult; trackingLoading: boolean; savingWeight: boolean
  onToggle: () => void; onOpen: () => void; onSaveWeight: (text: string) => void
  onClearWeight: () => void; onClearSerialize: () => void; onSsPull: () => void
}) {
  const mystery = isMysteryOrder(o)
  const paidShipping = o.orderSource === 'backmarket' ? o.items.reduce((s, i) => s + (i.shippingPrice ? parseFloat(i.shippingPrice) : 0), 0) : 0
  const wdDone = o.workflowStatus === 'SHIPPED' || o.workflowStatus === 'CANCELLED'
  const wantsWeight = !!o.weightDimsRequested && !o.weightDimsEnteredAt && !wdDone
  const hasWeight = !!o.weightDimsRequested && !!o.weightDimsEnteredAt && !wdDone
  const needsSerialize = !!o.pleaseSerialize && o.workflowStatus !== 'SHIPPED' && o.workflowStatus !== 'CANCELLED'
  const shipBy = o.latestShipDate ?? (o.orderSource === 'backmarket' ? o.latestDeliveryDate : null)
  const dayDiff = shipBy ? shipByDiff(shipBy) : null
  const tn = o.label?.trackingNumber ?? ((tab === 'shipped') ? o.shipTracking : null)
  const logo = o.presetRateAmount ? carrierLogo(o.presetRateCarrier, o.presetRateService) : null
  const missingSs = (o.orderSource === 'amazon' || o.orderSource === 'backmarket') && o.ssOrderId == null && !o.shipToCity
  const [skipReasonOpen, setSkipReasonOpen] = useState(false)

  return (
    <div className={clsx('relative isolate rounded-2xl bg-white border shadow-sm overflow-hidden',
      selected && 'ring-2 ring-amazon-blue',
      mystery ? 'border-fuchsia-400 bg-fuchsia-50' : o.isBuyerRequestedCancel ? 'border-amber-300 bg-amber-50' : needsSerialize ? 'border-violet-400 bg-violet-50' : wantsWeight ? 'border-yellow-400 bg-yellow-50' : hasWeight ? 'border-green-300 bg-green-50' : missingSs ? 'border-yellow-200' : 'border-gray-200')}>
      <MarketplaceWatermark source={o.orderSource} />
      <div className="flex items-start gap-1 px-1 pt-1">
        <TapCheck checked={selected} onChange={onToggle} label={`Select ${orderLabel(o)}`} />
        <button type="button" onClick={onOpen} className="flex-1 min-w-0 text-left py-2 pr-2">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-bold text-[15px] text-amazon-blue">{orderLabel(o)}</span>
                <span className="text-[11px] font-semibold text-gray-500 uppercase">{o.orderSource ?? 'amazon'}</span>
                {o.isPrime && <Badge cls="bg-sky-100 text-sky-700">PRIME</Badge>}
                {mystery && <Badge cls="bg-fuchsia-600 text-white">MYSTERY</Badge>}
                {o.isReplacement && <Badge cls="bg-blue-100 text-blue-800">REPL</Badge>}
                {paidShipping > 0 && <Badge cls="bg-amber-500 text-white">SHIP ${paidShipping.toFixed(2)}</Badge>}
                {o.requiresTransparency && <Badge cls="bg-teal-100 text-teal-800">T</Badge>}
                {o.isBuyerRequestedCancel && <Badge cls="bg-amber-100 text-amber-800">CANCEL</Badge>}
                {wantsWeight && <Badge cls="bg-yellow-400 text-yellow-950">WEIGHT & DIMS</Badge>}
                {hasWeight && <Badge cls="bg-green-600 text-white">W&D ✓</Badge>}
                {needsSerialize && <Badge cls="bg-violet-600 text-white">SERIALIZE</Badge>}
                {retrieving && <Badge cls="bg-indigo-100 text-indigo-700">LABELS…</Badge>}
              </div>
              <div className="text-[13px] text-gray-800 mt-0.5 truncate">
                {o.shipToName ?? o.wholesaleCustomerName ?? '—'}
                {(o.customerOrderCount ?? 0) > 1 ? ` (${o.customerOrderCount})` : ''}
                {o.shipToCity ? ` · ${o.shipToCity}, ${o.shipToState ?? ''}` : ''}
              </div>
              {o.orderSource !== 'wholesale' && <div className="text-[11px] font-mono text-gray-500 truncate">{o.amazonOrderId}</div>}
            </div>
            <div className="text-right shrink-0">
              <div className="text-sm font-semibold text-gray-900">{orderTotal(o)}</div>
              <span className={clsx('inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded', WORKFLOW_BADGE[o.workflowStatus] ?? 'bg-gray-100 text-gray-600')}>
                {WORKFLOW_LABEL[o.workflowStatus] ?? o.workflowStatus}
              </span>
            </div>
          </div>
          <div className="mt-2 space-y-1">
            {o.items.map(i => (
              <div key={i.id} className="flex items-start gap-1.5">
                <span className={clsx('text-[12px] tabular-nums', i.quantityOrdered > 1 ? 'font-bold text-red-600' : 'text-gray-400')}>{i.quantityOrdered}×</span>
                <div className="min-w-0">
                  <span className="text-[13px] font-semibold text-gray-900">{i.internalSku ?? i.sellerSku ?? i.title ?? 'Accessory'}</span>
                  {i.mappedGradeName && <span className="ml-1"><GradeBadge grade={i.mappedGradeName} size="xs" /></span>}
                  {i.title && (i.internalSku || i.sellerSku) && <div className="text-[11px] text-gray-400 truncate">{i.title}</div>}
                </div>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-gray-500">
            <span>{fmtShort(o.purchaseDate)}</span>
            {shipBy && dayDiff != null && (
              <span className={clsx('whitespace-nowrap', o.workflowStatus === 'SHIPPED' ? 'text-gray-500' : dayDiff < 0 ? 'text-red-600 font-semibold' : dayDiff === 0 ? 'text-amber-600 font-semibold' : 'text-gray-700 font-semibold')}>
                Ship {dayDiff === 0 ? 'today' : fmtShort(shipBy)}
              </span>
            )}
            {o.appliedPackagePreset && <span className="truncate max-w-[120px]">{o.appliedPackagePreset.name}</span>}
            <span className="ml-auto inline-flex flex-wrap items-center justify-end gap-x-1.5 gap-y-1 text-gray-800 font-medium">
              <MobileAutoProcessBadge order={o} reasonOpen={skipReasonOpen} onToggleReason={() => setSkipReasonOpen(v => !v)} />
              {rating ? <Loader2 size={12} className="animate-spin" /> : o.presetRateError ? <span className="text-red-600">Rate err</span> : o.presetRateAmount ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {logo && <img src={logo} alt="" className="h-3.5 w-auto" />}
                  {fmtMoney(o.presetRateAmount)}
                </>
              ) : null}
            </span>
          </div>
          {skipReasonOpen && o.autoProcessStatus === 'SKIPPED' && (
            <span role="note" onClick={e => { e.stopPropagation(); e.preventDefault(); setSkipReasonOpen(false) }}
              className="mt-1.5 block rounded-xl bg-gray-900 px-3 py-2 text-left text-[12px] font-normal leading-snug text-white">
              <span className="block text-[10px] font-semibold uppercase tracking-wide text-orange-300 mb-0.5">Auto Process skipped this order</span>
              {o.autoProcessSkipReason?.trim() || 'No reason recorded'}
            </span>
          )}
          {(tab === 'awaiting' || tab === 'shipped') && tn && (
            <div className="mt-1 text-[12px]">
              <a href={trackingUrl(tn)} target="_blank" rel="noopener noreferrer" className="font-mono text-amazon-blue" onClick={e => e.stopPropagation()}>{tn}</a>
              {tab === 'shipped' && (
                <span className="ml-2 text-gray-500">{trackingLoading ? 'Tracking…' : tracking && 'status' in tracking ? tracking.status : tracking && 'error' in tracking ? tracking.error : ''}</span>
              )}
            </div>
          )}
        </button>
        <button type="button" onClick={onOpen} aria-label="Order actions" className="w-11 h-11 flex items-center justify-center text-gray-400"><MoreHorizontal size={20} /></button>
      </div>
      {missingSs && (
        <div className="px-3 pb-2">
          <button type="button" onClick={onSsPull} className="h-11 px-3 rounded-xl bg-yellow-100 text-yellow-800 text-sm font-semibold">Pull from ShipStation</button>
        </div>
      )}
      {o.weightDimsRequested && (
        <div className="px-3 pb-3 flex items-center gap-2">
          <input defaultValue={o.weightDimsText ?? ''} placeholder="Weight & dims, e.g. 5 lb, 12×9×3 in"
            disabled={savingWeight} onBlur={e => onSaveWeight(e.target.value)}
            className={inputCls} />
          <button type="button" onClick={onClearWeight} aria-label="Clear weight request" className="w-11 h-11 flex items-center justify-center text-gray-400"><X size={16} /></button>
        </div>
      )}
      {needsSerialize && (
        <div className="px-3 pb-3">
          <button type="button" onClick={onClearSerialize} className="h-11 px-3 rounded-xl bg-violet-100 text-violet-800 text-sm font-semibold">Clear please-serialize</button>
        </div>
      )}
    </div>
  )
}

function Badge({ children, cls }: { children: React.ReactNode; cls: string }) {
  return <span className={clsx('text-[10px] font-bold px-1.5 py-0.5 rounded', cls)}>{children}</span>
}

function OrderActions({ order: o, tab, busy, ssConnected, retrieving, onClose, onDetail, onProcess, onWsProcess, onVerify, onShip, onManual, onBmManual, onWsSerialize, onWsShip, onUnserialize, onLabels, onPrint, onInvoice, onCancel, onUnprocess, onReinstate, onConfirmBm, onVoid, onSsPull }: {
  order: Order; tab: ActiveTab; busy: boolean; ssConnected: boolean; retrieving: boolean
  onClose: () => void; onDetail: () => void; onProcess: () => void; onWsProcess: () => void
  onVerify: () => void; onShip: () => void; onManual: () => void; onBmManual: () => void
  onWsSerialize: () => void; onWsShip: () => void; onUnserialize: () => void; onLabels: () => void
  onPrint: () => void; onInvoice: () => void; onCancel: () => void; onUnprocess: () => void
  onReinstate: () => void; onConfirmBm: () => void; onVoid: () => void; onSsPull: () => void
}) {
  const ws = o.orderSource === 'wholesale'
  const bm = o.orderSource === 'backmarket'
  const totalSer = o.items.filter(i => i.isSerializable).reduce((s, i) => s + i.quantityOrdered, 0)
  const assigned = o.serialAssignments?.length ?? 0
  const fully = totalSer > 0 && assigned >= totalSer
  const partial = totalSer > 0 && assigned > 0 && assigned < totalSer
  const needsSer = totalSer > 0 && assigned === 0
  const labelAgeOk = o.label && (Date.now() - new Date(o.label.createdAt).getTime() < 24 * 60 * 60 * 1000)
  const A = ({ children, onClick, tone = 'secondary' }: { children: React.ReactNode; onClick: () => void; tone?: 'primary' | 'secondary' | 'danger' | 'success' }) => (
    <Btn tone={tone} className="w-full" disabled={busy} onClick={onClick}>{children}</Btn>
  )

  return (
    <MSheet title={orderLabel(o)} subtitle={`${(o.orderSource ?? 'amazon').toUpperCase()} · ${o.shipToName ?? o.wholesaleCustomerName ?? ''}`} onClose={onClose}>
      <div className="p-4 space-y-2">
        {!ws && <A onClick={onDetail}>View order details</A>}
        {tab === 'pending' && (ws
          ? <A tone="primary" onClick={onWsProcess}><Package size={16} /> Process</A>
          : <>
              <A tone="primary" onClick={onProcess}><Package size={16} /> Process</A>
              <A tone="danger" onClick={onCancel}><Ban size={16} /> Cancel order</A>
            </>)}
        {tab === 'unshipped' && (ws ? <>
          {(needsSer || partial) && <A tone="primary" onClick={onWsSerialize}><Hash size={16} /> Serialize{partial ? ` (${assigned}/${totalSer})` : ''}</A>}
          {fully && <A onClick={onUnserialize}><Hash size={16} /> Manage serials</A>}
          {(totalSer === 0 || fully || needsSer) && <A tone="success" onClick={onWsShip}><Truck size={16} /> Ship</A>}
          {o.hasShippingLabel && <A onClick={onPrint}><Printer size={16} /> Print label</A>}
        </> : bm ? <>
          {o.orderStatus === 'Unshipped' && !o.isReplacement && <A tone="success" onClick={onConfirmBm}><CheckCircle2 size={16} /> Confirm on Back Market</A>}
          {(o.orderStatus !== 'Unshipped' || o.isReplacement) && <>
            <A tone="primary" onClick={onShip}><Truck size={16} /> {ssConnected ? 'Ship' : 'Ship (connect ShipStation)'}</A>
            <A onClick={onBmManual}><Truck size={16} /> Manual ship</A>
          </>}
          <A onClick={onUnprocess}><RotateCcw size={16} /> Unprocess</A>
        </> : <>
          {!fully && <A tone="primary" onClick={onShip}><Truck size={16} /> {ssConnected ? 'Ship' : 'Ship (connect ShipStation)'}</A>}
          {fully ? <A onClick={onManual}><Truck size={16} /> Manual ship</A> : <A onClick={onVerify}><Hash size={16} /> Serialize</A>}
          {fully && <A onClick={onUnserialize}><Hash size={16} /> Manage serials</A>}
          {canHaveUploadedLabels(o) && <A onClick={onLabels}><Upload size={16} /> {retrieving ? 'Retrieving labels…' : `Labels${o._count?.labelUploads ? ` ${o._count.labelUploads}` : ''}`}</A>}
          <A onClick={onUnprocess}><RotateCcw size={16} /> Unprocess</A>
          <A tone="danger" onClick={onCancel}><Ban size={16} /> Cancel order</A>
        </>)}
        {tab === 'awaiting' && <>
          {o.label && <A onClick={onPrint}><Printer size={16} /> Print label</A>}
          <A tone="primary" onClick={onVerify}><Hash size={16} /> Verify</A>
          {fully && <A onClick={onManual}><Truck size={16} /> Manual ship</A>}
          {fully && <A onClick={onUnserialize}><Hash size={16} /> Manage serials</A>}
          {o.label && <A tone="danger" onClick={onVoid}><Ban size={16} /> Void label</A>}
          <A tone="danger" onClick={onCancel}><Ban size={16} /> Cancel order</A>
        </>}
        {tab === 'shipped' && <>
          {o.label && !ws && <A onClick={onPrint}><Printer size={16} /> Print label</A>}
          {ws && o.hasShippingLabel && <A onClick={onPrint}><Printer size={16} /> Print label</A>}
          <A onClick={onInvoice}><FileText size={16} /> Invoice PDF</A>
          {o.label && !ws && labelAgeOk && <A tone="danger" onClick={onVoid}><Ban size={16} /> Void label</A>}
        </>}
        {tab === 'cancelled' && <A tone="success" onClick={onReinstate}><RotateCcw size={16} /> Reinstate</A>}
        {!ws && (o.ssOrderId == null && !o.shipToCity) && <A onClick={onSsPull}><Link2 size={16} /> Pull from ShipStation</A>}
        {o.orderSource !== 'wholesale' && (
          <a href={bm ? `https://www.backmarket.com/dashboard/sales/orders/${o.amazonOrderId}` : `https://sellercentral.amazon.com/orders-v3/order/${o.amazonOrderId}`}
            target="_blank" rel="noopener noreferrer"
            className="flex items-center justify-center gap-2 h-11 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">
            <ExternalLink size={16} /> Open marketplace order
          </a>
        )}
      </div>
    </MSheet>
  )
}
