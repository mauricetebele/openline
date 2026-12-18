'use client'
import { useEffect, useState, useCallback, useMemo } from 'react'
import { Plus, X, Loader2, Trash2, Truck, Printer, RefreshCcw, Wrench, Building2, ArrowLeft, CheckCircle2, Ban, DollarSign, FileSpreadsheet, MapPin, Pencil, ChevronUp, ChevronDown, ChevronsUpDown, Download, Mail, PackageCheck, Undo2 } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { printAllLabels, openLabel } from '@/lib/print-labels'

/* eslint-disable @typescript-eslint/no-explicit-any */

// ─── Types ──────────────────────────────────────────────────────────────────
interface Vendor { id: string; companyName: string; email: string | null; phone: string | null; address1: string | null; address2: string | null; city: string | null; state: string | null; postal: string | null; country: string; isActive: boolean; repairLocationId: string | null }
interface LocOption { id: string; label: string }
interface RepairType { id: string; name: string; isActive: boolean }
interface OrderRow { id: string; orderNumber: number; status: string; vendorName: string; itemCount: number; totalCost: number; createdAt: string; outboundTracking: string | null; inboundTracking: string | null; outboundPickedUpAt?: string | null }
interface Item { id: string; serialNumber: string; serialStatus: string | null; sku: string | null; model: string | null; grade: string | null; location: string | null; repairTypeId: string | null; repairTypeName: string | null; repairCost: number | null; status: string; repairSummary: string | null; receivedAt: string | null; receivedLocation: string | null }
interface OrderDetail { id: string; orderNumber: number; status: string; notes: string | null; vendor: Vendor; outboundCarrier: string | null; outboundTracking: string | null; outboundPickedUpAt: string | null; inboundCarrier: string | null; inboundTracking: string | null; items: Item[]; totalCost: number }

const money = (n: number | null | undefined) => n == null ? '—' : `$${Number(n).toFixed(2)}`
const fmtD = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
// Pickup dates are calendar days stored at 12:00 UTC — format in UTC so they never shift a day.
const fmtPickup = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
function statusTone(st: string | null | undefined): string {
  const s = (st ?? '').toLowerCase()
  if (s.includes('deliver') && !s.includes('out for')) return 'bg-green-100 text-green-700'
  if (s.includes('exception') || s.includes('fail') || s.includes('return to sender')) return 'bg-red-100 text-red-700'
  // Any other tracked status (in transit, picked up, label created, …) is blue.
  return 'bg-blue-100 text-blue-700'
}
const inputCls = 'w-full h-8 px-2 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 text-sm focus:outline-none focus:ring-1 focus:ring-amazon-blue'
const STATUS_COLOR: Record<string, string> = { DRAFT: 'bg-gray-100 text-gray-600', SHIPPED_OUT: 'bg-blue-100 text-blue-700', AT_VENDOR: 'bg-amber-100 text-amber-700', RETURNED: 'bg-indigo-100 text-indigo-700', COMPLETED: 'bg-green-100 text-green-700', CANCELLED: 'bg-red-100 text-red-600' }

const SERVICES: Record<string, { code: string; label: string }[]> = {
  ups: [{ code: '03', label: 'UPS Ground' }, { code: '02', label: 'UPS 2nd Day Air' }, { code: '01', label: 'UPS Next Day Air' }],
  fedex: [{ code: 'FEDEX_GROUND', label: 'FedEx Ground' }, { code: 'FEDEX_2_DAY', label: 'FedEx 2Day' }, { code: 'STANDARD_OVERNIGHT', label: 'FedEx Standard Overnight' }],
  ss: [{ code: 'ups_ground', label: 'UPS Ground' }, { code: 'ups_2nd_day_air', label: 'UPS 2nd Day Air' }, { code: 'ups_next_day_air', label: 'UPS Next Day Air' }],
}

async function api(url: string, method = 'GET', body?: any) {
  const res = await fetch(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `${res.status}`)
  return data
}

export default function RepairOrders() {
  const [tab, setTab] = useState<'orders' | 'vendors' | 'types'>('orders')
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap gap-1 mb-4">
        {([['orders', 'Repair Orders', Wrench], ['vendors', 'Vendors', Building2], ['types', 'Repair Types', Wrench]] as const).map(([k, label, Icon]) => (
          <button key={k} onClick={() => { setTab(k); setOpenId(null) }}
            className={clsx('px-3 py-1.5 text-sm font-medium rounded-md flex items-center gap-1.5', tab === k ? 'bg-amazon-blue text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-300')}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>
      {tab === 'orders' ? (openId ? <Detail id={openId} onBack={() => setOpenId(null)} /> : <OrdersList onOpen={setOpenId} />)
        : tab === 'vendors' ? <VendorsTab />
        : <TypesTab />}
    </div>
  )
}

// ─── Orders list ────────────────────────────────────────────────────────────
function OrdersList({ onOpen }: { onOpen: (id: string) => void }) {
  const [orders, setOrders] = useState<OrderRow[]>([])
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [vendorId, setVendorId] = useState('')

  const load = useCallback(() => { setLoading(true); api('/api/repair-orders').then(setOrders).catch(() => {}).finally(() => setLoading(false)) }, [])
  useEffect(() => { load(); api('/api/repair-vendors').then((v: Vendor[]) => { setVendors(v); setVendorId(v.find(x => x.isActive)?.id ?? '') }).catch(() => {}) }, [load])

  async function create() {
    if (!vendorId) { toast.error('Add a vendor first (Vendors tab)'); return }
    setCreating(true)
    try { const o = await api('/api/repair-orders', 'POST', { vendorId }); onOpen(o.id) }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setCreating(false) }
  }

  async function del(o: OrderRow) {
    if (o.status !== 'DRAFT') return
    if (!confirm(`Delete draft RO-${String(o.orderNumber).padStart(4, '0')}? This can't be undone.`)) return
    try { await api(`/api/repair-orders/${o.id}`, 'DELETE'); toast.success('Draft repair order deleted'); load() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to delete') }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={clsx(inputCls, 'max-w-xs')} value={vendorId} onChange={e => setVendorId(e.target.value)}>
          {vendors.length === 0 && <option value="">No vendors — add one</option>}
          {vendors.filter(v => v.isActive).map(v => <option key={v.id} value={v.id}>{v.companyName}</option>)}
        </select>
        <button onClick={create} disabled={creating || !vendorId} className="inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium disabled:opacity-50">
          {creating ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} New Repair Order
        </button>
      </div>
      {loading ? <div className="py-8 text-center text-gray-400"><Loader2 className="animate-spin inline" /></div>
        : orders.length === 0 ? <div className="py-8 text-center text-sm text-gray-400">No repair orders yet.</div>
        : (
          <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-x-auto md:overflow-hidden">
            <table className="w-full min-w-[640px] md:min-w-0 text-sm">
              <thead className="bg-gray-50 dark:bg-gray-800 text-gray-500 text-xs">
                <tr><th className="text-left px-3 py-2">RO #</th><th className="text-left px-3 py-2">Vendor</th><th className="text-left px-3 py-2">Status</th><th className="text-right px-3 py-2">Units</th><th className="text-right px-3 py-2">Repair Cost</th><th className="text-left px-3 py-2">Created</th><th className="px-3 py-2 w-8" /></tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {orders.map(o => (
                  <tr key={o.id} onClick={() => onOpen(o.id)} className="cursor-pointer hover:bg-blue-50/50 dark:hover:bg-gray-800/60">
                    <td className="px-3 py-1.5 font-semibold text-amazon-blue">RO-{String(o.orderNumber).padStart(4, '0')}</td>
                    <td className="px-3 py-1.5 text-gray-700 dark:text-gray-300">{o.vendorName}</td>
                    <td className="px-3 py-1.5"><span className={clsx('inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium', STATUS_COLOR[o.status])}>{o.status.replace('_', ' ')}</span>{o.outboundPickedUpAt && <span className="ml-1 text-[10px] text-teal-700" title="Picked up by the repair vendor">· Picked up {fmtPickup(o.outboundPickedUpAt)}</span>}</td>
                    <td className="px-3 py-1.5 text-right text-gray-600">{o.itemCount}</td>
                    <td className="px-3 py-1.5 text-right text-gray-800 dark:text-gray-200">{money(o.totalCost)}</td>
                    <td className="px-3 py-1.5 text-gray-500 whitespace-nowrap">{new Date(o.createdAt).toLocaleDateString()}</td>
                    <td className="px-2 py-1.5 text-right">
                      {o.status === 'DRAFT' && (
                        <button onClick={(e) => { e.stopPropagation(); del(o) }} title="Delete draft repair order"
                          className="p-2 -m-2 md:p-0 md:m-0 text-gray-300 hover:text-red-500"><Trash2 size={13} /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </div>
  )
}

// ─── Order detail ───────────────────────────────────────────────────────────
function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const [order, setOrder] = useState<OrderDetail | null>(null)
  const [types, setTypes] = useState<RepairType[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [serials, setSerials] = useState('')
  const [busy, setBusy] = useState(false)
  const [assignType, setAssignType] = useState('')
  const [assignCost, setAssignCost] = useState('')
  const [tracking, setTracking] = useState<any>(null)
  const [labelDir, setLabelDir] = useState<null | 'outbound' | 'inbound'>(null)
  const [locs, setLocs] = useState<LocOption[]>([])
  const [receiveOpen, setReceiveOpen] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [emailTo, setEmailTo] = useState('')
  const [emailSending, setEmailSending] = useState(false)
  const [sortKey, setSortKey] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const toggleSort = (k: string) => { if (sortKey === k) setSortDir(d => d === 'asc' ? 'desc' : 'asc'); else { setSortKey(k); setSortDir('asc') } }

  const load = useCallback(() => api(`/api/repair-orders/${id}`).then(setOrder).catch(() => {}), [id])
  useEffect(() => {
    load(); api('/api/repair-types').then(setTypes).catch(() => {})
    api('/api/warehouses').then((d: { data: { name: string; locations: { id: string; name: string }[] }[] }) => {
      const flat: LocOption[] = []
      for (const w of d.data ?? []) for (const l of w.locations ?? []) flat.push({ id: l.id, label: `${w.name} — ${l.name}` })
      setLocs(flat)
    }).catch(() => {})
  }, [load])

  const toggle = (i: string) => setSelected(p => { const n = new Set(p); if (n.has(i)) n.delete(i); else n.add(i); return n })
  const allSel = order && order.items.length > 0 && selected.size === order.items.length

  async function addSerials() {
    if (!serials.trim()) return
    setBusy(true)
    try {
      const r = await api(`/api/repair-orders/${id}/items`, 'POST', { serials: serials.split(/[\n\r,\t]+/) })
      setSerials(''); await load()
      toast.success(`Added ${r.added}${r.errors?.length ? ` — ${r.errors.length} skipped` : ''}`)
      if (r.errors?.length) toast(r.errors.slice(0, 6).join('\n'))
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setBusy(false) }
  }
  async function assign() {
    if (selected.size === 0) { toast.error('Select rows first'); return }
    const body: any = { itemIds: Array.from(selected) }
    if (assignType) body.repairTypeId = assignType
    if (assignCost !== '') body.repairCost = Number(assignCost)
    setBusy(true)
    try { await api(`/api/repair-orders/${id}/items`, 'PATCH', body); await load(); toast.success('Assigned') }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setBusy(false) }
  }
  async function removeSel() {
    if (selected.size === 0) return
    if (!confirm(`Remove ${selected.size} unit(s) from this order?`)) return
    setBusy(true)
    try { await api(`/api/repair-orders/${id}/items`, 'DELETE', { itemIds: Array.from(selected) }); setSelected(new Set()); await load() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setBusy(false) }
  }
  async function deleteDraft() {
    if (order?.status !== 'DRAFT') return
    if (!confirm(`Delete draft RO-${String(order.orderNumber).padStart(4, '0')}? This removes the draft and its ${order.items.length} item(s) and can't be undone.`)) return
    setBusy(true)
    try { await api(`/api/repair-orders/${id}`, 'DELETE'); toast.success('Draft repair order deleted'); onBack() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to delete') }
    finally { setBusy(false) }
  }
  async function setStatus(status: string) {
    try { await api(`/api/repair-orders/${id}`, 'PATCH', { status }); await load() } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') }
  }
  const [relocating, setRelocating] = useState(false)
  async function relocate() {
    setRelocating(true)
    try {
      const r = await api(`/api/repair-orders/${id}/relocate`, 'POST')
      toast.success(r.moved > 0 ? `Moved ${r.moved} unit${r.moved !== 1 ? 's' : ''} into ${r.locationName}` : `Units already at ${r.locationName ?? 'the in-repair location'}`)
      await load()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setRelocating(false) }
  }
  async function loadTracking() {
    try { setTracking(await api(`/api/repair-orders/${id}/tracking`)) } catch { /* ignore */ }
  }
  async function sendPoEmail() {
    const to = emailTo.trim()
    if (!to) { toast.error('Enter a recipient email'); return }
    setEmailSending(true)
    try {
      const r = await api(`/api/repair-orders/${id}/email-po`, 'POST', { to })
      toast.success(`Repair PO emailed to ${r.to}`)
      setEmailOpen(false)
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed to send') } finally { setEmailSending(false) }
  }

  const [voiding, setVoiding] = useState<null | 'outbound' | 'inbound'>(null)
  async function voidLabel(dir: 'outbound' | 'inbound') {
    if (!confirm(`Void the ${dir === 'outbound' ? 'outbound (to vendor)' : 'inbound (back to us)'} label? This cancels it with the carrier and clears the tracking so you can create a new one.`)) return
    setVoiding(dir)
    try {
      const r = await api(`/api/repair-orders/${id}/label/void`, 'POST', { direction: dir })
      toast.success(`Voided ${dir} label${r?.carrierVoided === false ? ' (carrier reported an issue — cleared anyway)' : ''}`)
      await load(); loadTracking()
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Void failed'
      if (/carrier void failed/i.test(msg) && confirm(`${msg}\n\nForce-clear the label anyway (mark it voided here even though the carrier rejected it)?`)) {
        try { await api(`/api/repair-orders/${id}/label/void`, 'POST', { direction: dir, force: true }); toast.success('Label cleared'); await load(); loadTracking() }
        catch (e2) { toast.error(e2 instanceof Error ? e2.message : 'Failed') }
      } else { toast.error(msg) }
    } finally { setVoiding(null) }
  }

  // Vendor pickup (instead of shipping out with an outbound label).
  const [pickupOpen, setPickupOpen] = useState(false)
  const [pickupDate, setPickupDate] = useState('')
  const [pickupBusy, setPickupBusy] = useState(false)
  function openPickup() {
    setPickupDate(order?.outboundPickedUpAt ? order.outboundPickedUpAt.slice(0, 10) : todayYmd())
    setPickupOpen(true)
  }
  async function savePickup() {
    if (!pickupDate) { toast.error('Choose the pickup date'); return }
    setPickupBusy(true)
    try {
      const r = await api(`/api/repair-orders/${id}/pickup`, 'POST', { date: pickupDate })
      toast.success(r.corrected ? 'Pickup date updated'
        : `Marked picked up by vendor${r.relocation?.moved ? ` — moved ${r.relocation.moved} unit${r.relocation.moved !== 1 ? 's' : ''} into ${r.relocation.locationName}` : ''}`)
      setPickupOpen(false)
      await load()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setPickupBusy(false) }
  }
  async function undoPickup() {
    if (!confirm('Undo the vendor pickup? The order goes back to DRAFT (like voiding an outbound label) and its units are no longer locked as at the repair vendor. Units are not moved back automatically.')) return
    setPickupBusy(true)
    try { await api(`/api/repair-orders/${id}/pickup`, 'DELETE'); toast.success('Pickup undone'); setPickupOpen(false); await load() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setPickupBusy(false) }
  }

  // Column sorting for the items grid.
  const sortVal = (it: Item): string | number => {
    switch (sortKey) {
      case 'serial': return it.serialNumber ?? ''
      case 'sku': return it.sku ?? ''
      case 'model': return it.model ?? ''
      case 'grade': return it.grade ?? ''
      case 'repairType': return it.repairTypeName ?? ''
      case 'cost': return it.repairCost ?? -1
      case 'status': return it.status ?? ''
      case 'received': return it.receivedAt ?? ''
      case 'location': return it.serialStatus === 'OUT_OF_STOCK' ? 'OUT OF STOCK' : (it.location ?? '')
      default: return ''
    }
  }
  const sortedItems = useMemo(() => {
    if (!order) return []
    if (!sortKey) return order.items
    const arr = [...order.items].sort((a, b) => {
      const av = sortVal(a), bv = sortVal(b)
      const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv))
      return sortDir === 'asc' ? cmp : -cmp
    })
    return arr
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, sortKey, sortDir])
  function sortTh(k: string, label: string, align: 'text-left' | 'text-right' = 'text-left') {
    return (
      <th className={clsx('px-3 py-2 cursor-pointer select-none hover:text-gray-700 transition-colors', align)} onClick={() => toggleSort(k)}>
        <span className={clsx('inline-flex items-center gap-1', align === 'text-right' && 'justify-end')}>
          {label}
          {sortKey === k ? (sortDir === 'asc' ? <ChevronUp size={11} /> : <ChevronDown size={11} />) : <ChevronsUpDown size={11} className="text-gray-300" />}
        </span>
      </th>
    )
  }

  if (!order) return <div className="py-8 text-center text-gray-400"><Loader2 className="animate-spin inline" /></div>

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700"><ArrowLeft size={14} /> Back</button>

      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-bold">RO-{String(order.orderNumber).padStart(4, '0')}</h2>
        <span className={clsx('inline-flex px-2 py-0.5 rounded text-xs font-medium', STATUS_COLOR[order.status])}>{order.status.replace('_', ' ')}</span>
        {order.outboundPickedUpAt && <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-teal-100 text-teal-700"><PackageCheck size={12} /> Picked up {fmtPickup(order.outboundPickedUpAt)}</span>}
        <span className="text-sm text-gray-500">{order.vendor.companyName}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {order.vendor.repairLocationId && order.status !== 'DRAFT' && order.status !== 'CANCELLED' && (
            <button onClick={relocate} disabled={relocating}
              title="Move these units into the vendor's in-repair location (for orders shipped before the location was mapped)"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-purple-300 text-purple-700 text-xs font-medium hover:bg-purple-50 disabled:opacity-50">
              <MapPin size={13} /> {relocating ? 'Moving…' : 'Move to In-Repair Location'}
            </button>
          )}
          <a href={`/api/repair-orders/${id}/po-document`}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-green-300 text-green-700 text-xs font-medium hover:bg-green-50">
            <FileSpreadsheet size={13} /> Repair PO (Excel)
          </a>
          <button onClick={() => { setEmailTo(order.vendor.email ?? ''); setEmailOpen(true) }}
            title="Email the Repair PO spreadsheet to the vendor"
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-blue-300 text-blue-700 text-xs font-medium hover:bg-blue-50">
            <Mail size={13} /> Email PO
          </button>
          <select className="h-8 px-2 rounded border border-gray-300 text-xs" value={order.status} onChange={e => setStatus(e.target.value)}>
            {['DRAFT', 'SHIPPED_OUT', 'AT_VENDOR', 'RETURNED', 'COMPLETED', 'CANCELLED'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
          </select>
          {order.status === 'DRAFT' && (
            <button onClick={deleteDraft} disabled={busy}
              title="Delete this draft repair order"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-red-300 text-red-700 text-xs font-medium hover:bg-red-50 disabled:opacity-50">
              <Trash2 size={13} /> Delete Draft
            </button>
          )}
        </div>
      </div>

      {/* Shipping */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {(['outbound', 'inbound'] as const).map(dir => {
          const carrier = dir === 'outbound' ? order.outboundCarrier : order.inboundCarrier
          const trk = dir === 'outbound' ? order.outboundTracking : order.inboundTracking
          const sts: any[] | undefined = tracking?.[dir]
          const stByTn = new Map((sts ?? []).map((s: any) => [s.trackingNumber, s]))
          const parcels = (trk ?? '').split(',').map(t => t.trim()).filter(Boolean)
          return (
            <div key={dir} className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
              <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                <span className="text-xs font-semibold uppercase text-gray-500">{dir === 'outbound' ? 'Outbound → Vendor' : 'Inbound → Us'}</span>
                <div className="flex flex-wrap items-center gap-2">
                  {trk && <a href={`/api/repair-orders/${id}/label/pdf?direction=${dir}`} target="_blank" rel="noopener noreferrer" className="text-xs text-gray-500 hover:text-amazon-blue flex items-center gap-1"><Printer size={12} /> Print</a>}
                  {trk && <a href={`/api/repair-orders/${id}/label/pdf?direction=${dir}&dl=1`} className="text-xs text-gray-500 hover:text-amazon-blue flex items-center gap-1"><Download size={12} /> Download</a>}
                  {trk && <button onClick={() => voidLabel(dir)} disabled={voiding === dir} className="text-xs text-red-600 hover:underline flex items-center gap-1 disabled:opacity-50">{voiding === dir ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />} Void</button>}
                  {dir === 'outbound' && order.outboundPickedUpAt ? (<>
                    <button onClick={openPickup} disabled={pickupBusy} className="text-xs text-teal-700 hover:underline flex items-center gap-1 disabled:opacity-50"><Pencil size={12} /> Edit date</button>
                    <button onClick={undoPickup} disabled={pickupBusy} className="text-xs text-red-600 hover:underline flex items-center gap-1 disabled:opacity-50">{pickupBusy ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />} Undo pickup</button>
                  </>) : (<>
                    {dir === 'outbound' && !trk && order.status !== 'CANCELLED' && (
                      <button onClick={openPickup} title="The vendor picked the units up — no outbound label"
                        className="text-xs text-teal-700 hover:underline flex items-center gap-1"><PackageCheck size={12} /> Picked up by vendor</button>
                    )}
                    <button onClick={() => setLabelDir(dir)} className="text-xs text-amazon-blue hover:underline flex items-center gap-1"><Truck size={12} /> {trk ? 'New label' : 'Create label'}</button>
                  </>)}
                </div>
              </div>
              {dir === 'outbound' && pickupOpen && (
                <div className="mb-2 flex flex-wrap items-center gap-2 rounded border border-teal-200 bg-teal-50/60 dark:bg-teal-900/20 p-2">
                  <span className="text-xs text-teal-800 dark:text-teal-200">Picked up by {order.vendor.companyName} on</span>
                  <input type="date" value={pickupDate} max={todayYmd()} onChange={e => setPickupDate(e.target.value)}
                    className="h-7 px-1.5 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 text-xs" />
                  <button onClick={savePickup} disabled={pickupBusy || !pickupDate}
                    className="inline-flex items-center gap-1 h-7 px-3 rounded bg-teal-600 text-white text-xs font-medium disabled:opacity-50">
                    {pickupBusy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />} {order.outboundPickedUpAt ? 'Save date' : 'Mark picked up'}
                  </button>
                  <button onClick={() => setPickupOpen(false)} disabled={pickupBusy} className="text-xs text-gray-500 hover:text-gray-700">Cancel</button>
                  {!order.outboundPickedUpAt && <span className="basis-full text-[11px] text-gray-500">Sends the order out like a shipment: status → SHIPPED OUT, units move to the vendor&apos;s in-repair location and stay locked until received back.</span>}
                </div>
              )}
              {dir === 'outbound' && order.outboundPickedUpAt && parcels.length === 0 ? (
                <div className="text-xs"><span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-medium bg-teal-100 text-teal-700"><PackageCheck size={12} /> Picked up by vendor · {fmtPickup(order.outboundPickedUpAt)}</span></div>
              ) : parcels.length > 0 ? (
                <div className="space-y-1">
                  {parcels.map((tn, i) => {
                    const s = stByTn.get(tn)
                    return (
                      <div key={i} className="flex items-center justify-between gap-2 text-xs">
                        <span className="min-w-0 break-all font-mono text-gray-600 dark:text-gray-300"><span className="text-gray-400 mr-1">Box {i + 1}</span>{tn}<span className="text-gray-400 ml-1.5">{carrier}</span></span>
                        {s && (s.error
                          ? <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded font-medium bg-red-100 text-red-600">lookup failed</span>
                          : s.status
                            ? <span className={clsx('shrink-0 text-[10px] px-1.5 py-0.5 rounded font-medium', statusTone(s.status))}>{s.status}{s.deliveredAt ? ` · ${fmtD(s.deliveredAt)}` : s.estimatedDelivery ? ` · ETA ${fmtD(s.estimatedDelivery)}` : ''}</span>
                            : <span className="shrink-0 text-[10px] text-gray-400">no status</span>)}
                      </div>
                    )
                  })}
                </div>
              ) : <div className="text-xs text-gray-400">No label yet.</div>}
            </div>
          )
        })}
      </div>
      <button onClick={loadTracking} className="text-xs text-gray-500 hover:text-amazon-blue flex items-center gap-1"><RefreshCcw size={12} /> Refresh tracking status</button>

      {/* Add serials */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3 space-y-2">
        <label className="text-xs font-semibold text-gray-500">Add in-stock serials (paste, one per line)</label>
        <textarea rows={2} value={serials} onChange={e => setSerials(e.target.value)} className="w-full px-2 py-1.5 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 text-sm font-mono" placeholder="Serial numbers…" />
        <button onClick={addSerials} disabled={busy || !serials.trim()} className="h-8 px-4 rounded-md bg-amazon-blue text-white text-xs font-medium disabled:opacity-50">Add serials</button>
      </div>

      {/* Assign / actions */}
      {order.items.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-gray-50 dark:bg-gray-800 p-3">
          <div><label className="block text-[11px] text-gray-500 mb-0.5">Repair type</label>
            <select className={clsx(inputCls, 'w-44')} value={assignType} onChange={e => setAssignType(e.target.value)}>
              <option value="">— type —</option>{types.filter(t => t.isActive).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select></div>
          <div><label className="block text-[11px] text-gray-500 mb-0.5">Cost ($)</label><input type="number" step="0.01" className={clsx(inputCls, 'w-24')} value={assignCost} onChange={e => setAssignCost(e.target.value)} /></div>
          <button onClick={assign} disabled={busy} className="h-8 px-3 rounded-md bg-amazon-blue text-white text-xs font-medium disabled:opacity-50">Assign to selected ({selected.size})</button>
          <div className="flex-1" />
          <button onClick={() => setReceiveOpen(true)} disabled={busy} className="h-8 px-3 rounded-md bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 inline-flex items-center gap-1.5"><CheckCircle2 size={13} /> Receive Units</button>
          <button onClick={removeSel} disabled={busy} className="h-8 px-2 rounded-md border border-gray-300 text-gray-500 text-xs hover:bg-gray-100"><Trash2 size={13} /></button>
        </div>
      )}

      {receiveOpen && order && (
        <ReceiveModal
          orderId={id}
          items={order.items}
          preselected={selected}
          locs={locs}
          onClose={() => setReceiveOpen(false)}
          onDone={() => { setReceiveOpen(false); setSelected(new Set()); load() }}
        />
      )}

      {emailOpen && order && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !emailSending && setEmailOpen(false)}>
          <div className="bg-white dark:bg-gray-900 rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-3 border-b dark:border-gray-700">
              <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100 flex items-center gap-1.5"><Mail size={15} /> Email Repair PO — RO-{String(order.orderNumber).padStart(4, '0')}</h3>
              <button onClick={() => !emailSending && setEmailOpen(false)} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1">Send to</label>
                <input type="email" value={emailTo} onChange={e => setEmailTo(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !emailSending) sendPoEmail() }}
                  placeholder="vendor@example.com"
                  className="w-full h-9 rounded border border-gray-300 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100 px-2 text-sm focus:outline-none focus:ring-1 focus:ring-amazon-blue" />
                <p className="text-[11px] text-gray-400 mt-1">
                  {order.vendor.email
                    ? <>Defaulted to {order.vendor.companyName}&apos;s email — edit to send elsewhere.</>
                    : <>{order.vendor.companyName} has no email on file — enter a recipient.</>}
                </p>
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">The Repair PO spreadsheet (<span className="font-mono">Repair-PO-{String(order.orderNumber).padStart(4, '0')}.xlsx</span>) will be attached.</p>
            </div>
            <div className="px-5 py-3 border-t dark:border-gray-700 flex justify-end gap-2">
              <button onClick={() => setEmailOpen(false)} disabled={emailSending} className="px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50">Cancel</button>
              <button onClick={sendPoEmail} disabled={emailSending || !emailTo.trim()} className="px-3 py-1.5 text-xs bg-amazon-blue text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 inline-flex items-center gap-1.5">
                {emailSending ? <><Loader2 size={12} className="animate-spin" /> Sending…</> : <><Mail size={12} /> Send PO</>}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Items grid */}
      <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-x-auto md:overflow-hidden">
        <table className="w-full min-w-[960px] md:min-w-0 text-sm">
          <thead className="bg-gray-50 dark:bg-gray-800 text-gray-500 text-xs">
            <tr>
              <th className="w-8 px-2 py-2"><input type="checkbox" className="h-5 w-5 md:h-auto md:w-auto" checked={!!allSel} onChange={e => setSelected(e.target.checked ? new Set(order.items.map(i => i.id)) : new Set())} /></th>
              {sortTh('serial', 'Serial / IMEI')}
              {sortTh('sku', 'SKU')}
              {sortTh('model', 'Model Name')}
              {sortTh('grade', 'Grade')}
              {sortTh('repairType', 'Repair Type')}
              {sortTh('cost', 'Repair Cost', 'text-right')}
              {sortTh('status', 'Status')}
              {sortTh('received', 'Received')}
              {sortTh('location', 'Current Location')}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
            {order.items.length === 0 ? <tr><td colSpan={10} className="px-3 py-6 text-center text-gray-400 text-sm">No units yet — paste serials above.</td></tr>
              : sortedItems.map(it => (
                <tr key={it.id} className={clsx(selected.has(it.id) && 'bg-blue-50/50 dark:bg-gray-800/60')}>
                  <td className="px-2 py-1.5 text-center"><input type="checkbox" className="h-5 w-5 md:h-auto md:w-auto" checked={selected.has(it.id)} onChange={() => toggle(it.id)} /></td>
                  <td className="px-3 py-1.5 font-mono text-xs text-gray-700 dark:text-gray-300">{it.serialNumber}</td>
                  <td className="px-3 py-1.5 text-gray-700 dark:text-gray-300">{it.sku ?? '—'}</td>
                  <td className="px-3 py-1.5 text-gray-500 truncate max-w-[240px]" title={it.model ?? ''}>{it.model ?? '—'}</td>
                  <td className="px-3 py-1.5 text-gray-500">{it.grade ?? '—'}</td>
                  <td className="px-3 py-1.5 text-gray-700 dark:text-gray-300">{it.repairTypeName ?? <span className="text-gray-300">—</span>}</td>
                  <td className="px-3 py-1.5 text-right text-gray-800 dark:text-gray-200">{money(it.repairCost)}</td>
                  <td className="px-3 py-1.5">
                    <span className={clsx('inline-flex px-1.5 py-0.5 rounded text-[10px] font-medium', it.status === 'REPAIRED' ? 'bg-green-100 text-green-700' : it.status === 'REFUSED' ? 'bg-red-100 text-red-600' : 'bg-gray-100 text-gray-500')} title={it.repairSummary ?? ''}>{it.status}</span>
                  </td>
                  <td className="px-3 py-1.5 text-xs text-gray-500">
                    {it.receivedAt
                      ? <span title={new Date(it.receivedAt).toLocaleString()}>{it.receivedLocation ?? '✓'}</span>
                      : <span className="text-gray-300">—</span>}
                  </td>
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {it.serialStatus === 'OUT_OF_STOCK'
                      ? <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-gray-200 text-gray-600 uppercase tracking-wide" title="No longer in inventory (sold / shipped)">Out of Stock</span>
                      : (it.location ?? <span className="text-gray-300">—</span>)}
                  </td>
                </tr>
              ))}
          </tbody>
          {order.items.length > 0 && (
            <tfoot className="bg-gray-50 dark:bg-gray-800 text-xs font-semibold"><tr><td colSpan={6} className="px-3 py-1.5 text-right text-gray-500">Total repair cost</td><td className="px-3 py-1.5 text-right">{money(order.totalCost)}</td><td colSpan={3} /></tr></tfoot>
          )}
        </table>
      </div>

      {labelDir && <LabelModal orderId={id} direction={labelDir} onClose={() => setLabelDir(null)} onDone={() => { setLabelDir(null); load() }} />}
    </div>
  )
}

// ─── Label modal ────────────────────────────────────────────────────────────
function LabelModal({ orderId, direction, onClose, onDone }: { orderId: string; direction: 'outbound' | 'inbound'; onClose: () => void; onDone: () => void }) {
  const [path, setPath] = useState<'ups' | 'fedex' | 'ss'>('ups')
  const [serviceCode, setServiceCode] = useState(SERVICES.ups[0].code)
  const emptyBox = () => ({ weight: '', l: '', w: '', h: '' })
  const [boxes, setBoxes] = useState<{ weight: string; l: string; w: string; h: string }[]>([emptyBox()])
  const [busy, setBusy] = useState(false)
  const [rating, setRating] = useState(false)
  const [rate, setRate] = useState<{ total: number; currency: string } | null>(null)
  const [upsCreds, setUpsCreds] = useState<{ id: string; nickname: string; isDefault: boolean }[]>([])
  const [upsCredentialId, setUpsCredentialId] = useState('')
  useEffect(() => { setServiceCode(SERVICES[path][0].code) }, [path])
  useEffect(() => { setRate(null) }, [path, serviceCode, boxes, upsCredentialId])
  // Load UPS accounts for the UPS-Direct account picker.
  useEffect(() => {
    fetch('/api/ups/credentials').then(r => r.ok ? r.json() : null).then(d => {
      const list = Array.isArray(d?.accounts) ? d.accounts : []
      setUpsCreds(list)
      const def = list.find((c: { isDefault: boolean }) => c.isDefault) ?? list[0]
      if (def) setUpsCredentialId(def.id)
    }).catch(() => {})
  }, [])

  const setBox = (i: number, k: 'weight' | 'l' | 'w' | 'h', v: string) => setBoxes(p => p.map((b, j) => j === i ? { ...b, [k]: v } : b))

  function buildPackages() {
    return boxes.map(b => {
      const pkg: any = { weightValue: Number(b.weight), weightUnit: 'LBS' }
      if (b.l && b.w && b.h) Object.assign(pkg, { length: Number(b.l), width: Number(b.w), height: Number(b.h), dimUnit: 'IN' })
      return pkg
    })
  }
  async function getRate() {
    if (!boxes.every(b => Number(b.weight) > 0)) { toast.error('Enter a weight for every box'); return }
    setRating(true); setRate(null)
    try {
      const r = await api(`/api/repair-orders/${orderId}/label`, 'POST', { direction, path, serviceCode, packages: buildPackages(), rateOnly: true, ...(path === 'ups' && upsCredentialId ? { upsCredentialId } : {}) })
      setRate({ total: Number(r.total), currency: r.currency ?? 'USD' })
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Rate failed') } finally { setRating(false) }
  }

  async function create() {
    if (!boxes.every(b => Number(b.weight) > 0)) { toast.error('Enter a weight for every box'); return }
    setBusy(true)
    try {
      const r = await api(`/api/repair-orders/${orderId}/label`, 'POST', { direction, path, serviceCode, packages: buildPackages(), ...(path === 'ups' && upsCredentialId ? { upsCredentialId } : {}) })
      toast.success(`Label created — ${r.pieces?.length ?? 0} piece(s)`)
      const pieces = (r.pieces ?? []) as any[]
      if (pieces.length === 1) openLabel(pieces[0].labelBase64, pieces[0].labelFormat)
      else if (pieces.length > 1) await printAllLabels(pieces.map(p => ({ labelData: p.labelBase64, labelFormat: p.labelFormat })))
      onDone()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Label failed') } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-xl bg-white dark:bg-gray-900 shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b dark:border-gray-700">
          <h3 className="text-sm font-semibold">{direction === 'outbound' ? 'Outbound label → vendor' : 'Inbound label → us'}</h3>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
        </div>
        <div className="p-5 space-y-3">
          <div className="flex gap-2">{(['ups', 'fedex', 'ss'] as const).map(p => <button key={p} onClick={() => setPath(p)} className={clsx('flex-1 h-9 rounded-lg border text-xs font-semibold', path === p ? 'border-amazon-blue bg-blue-50 text-amazon-blue' : 'border-gray-200 text-gray-600')}>{p === 'ups' ? 'UPS' : p === 'fedex' ? 'FedEx' : 'ShipStation'}</button>)}</div>
          <div><label className="block text-[11px] text-gray-500 mb-0.5">Service</label><select className={inputCls} value={serviceCode} onChange={e => setServiceCode(e.target.value)}>{SERVICES[path].map(s => <option key={s.code} value={s.code}>{s.label}</option>)}</select></div>
          {path === 'ups' && (
            <div><label className="block text-[11px] text-gray-500 mb-0.5">UPS Account</label>
              <select className={inputCls} value={upsCredentialId} onChange={e => setUpsCredentialId(e.target.value)}>
                {upsCreds.length === 0 && <option value="">Default</option>}
                {upsCreds.map(c => <option key={c.id} value={c.id}>{c.nickname}{c.isDefault ? ' (default)' : ''}</option>)}
              </select>
            </div>
          )}
          <div className="space-y-1.5">
            <div className="grid grid-cols-[1.2rem_1fr_1fr_1fr_1fr_1.2rem] gap-2 text-[10px] text-gray-400 px-0.5">
              <span /><span>Weight (lb)</span><span>L (in)</span><span>W</span><span>H</span><span />
            </div>
            {boxes.map((b, i) => (
              <div key={i} className="grid grid-cols-[1.2rem_1fr_1fr_1fr_1fr_1.2rem] gap-2 items-center">
                <span className="text-[11px] text-gray-400">{i + 1}</span>
                <input type="number" step="0.1" className={inputCls} value={b.weight} onChange={e => setBox(i, 'weight', e.target.value)} />
                <input type="number" className={inputCls} value={b.l} onChange={e => setBox(i, 'l', e.target.value)} />
                <input type="number" className={inputCls} value={b.w} onChange={e => setBox(i, 'w', e.target.value)} />
                <input type="number" className={inputCls} value={b.h} onChange={e => setBox(i, 'h', e.target.value)} />
                {boxes.length > 1
                  ? <button onClick={() => setBoxes(p => p.filter((_, j) => j !== i))} className="text-gray-300 hover:text-red-500"><X size={14} /></button>
                  : <span />}
              </div>
            ))}
            <button onClick={() => setBoxes(p => [...p, emptyBox()])} className="text-xs text-amazon-blue hover:underline flex items-center gap-1"><Plus size={12} /> Add box</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-5 pb-4">
          <button onClick={getRate} disabled={rating || busy} className="h-9 px-3 rounded-md border border-gray-300 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 inline-flex items-center gap-1.5">{rating ? <Loader2 size={14} className="animate-spin" /> : <DollarSign size={14} />} Get Rate</button>
          {rate && <span className="text-sm font-semibold text-gray-800 dark:text-gray-100">{rate.currency} {rate.total.toFixed(2)}</span>}
          <button onClick={onClose} className="ml-auto h-9 px-4 rounded-md border border-gray-300 text-sm text-gray-600">Cancel</button>
          <button onClick={create} disabled={busy} className="h-9 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5">{busy ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />} Create & print</button>
        </div>
      </div>
    </div>
  )
}

// ─── Receive Units modal ────────────────────────────────────────────────────
// Per-serial receiving: mark each unit repaired/refused (+ reason), set/confirm
// the repair cost, choose the destination location, then receive. On the server
// this moves each unit, applies the cost for profitability, and writes a
// REPAIR_RETURNED history record (work type · vendor · cost).
function ReceiveModal({ orderId, items, preselected, locs, onClose, onDone }: {
  orderId: string
  items: Item[]
  preselected: Set<string>
  locs: LocOption[]
  onClose: () => void
  onDone: () => void
}) {
  // Units still awaiting receipt (a repair order can be received in batches).
  const unreceived = useMemo(() => items.filter(i => !i.receivedAt), [items])

  // The batch being received now. Seeded from any pre-checked rows; otherwise the
  // user pastes serials (vendor sent a partial shipment back) to build it.
  const [batch, setBatch] = useState<Set<string>>(
    () => new Set(Array.from(preselected).filter(id => unreceived.some(u => u.id === id))),
  )
  const targets = useMemo(() => unreceived.filter(i => batch.has(i.id)), [unreceived, batch])

  // Paste-serials box → add matching unreceived units to the batch.
  const [paste, setPaste] = useState('')
  const [pasteMsg, setPasteMsg] = useState<string | null>(null)

  function loadPasted() {
    const wanted = paste.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
    if (wanted.length === 0) return
    const unreceivedBySn = new Map(unreceived.map(i => [i.serialNumber.toUpperCase(), i.id]))
    const receivedSns = new Set(items.filter(i => i.receivedAt).map(i => i.serialNumber.toUpperCase()))
    const add = new Set(batch)
    let matched = 0
    const notFound: string[] = []
    const already: string[] = []
    const seen = new Set<string>()
    for (const w of wanted) {
      const key = w.toUpperCase()
      if (seen.has(key)) continue
      seen.add(key)
      const id = unreceivedBySn.get(key)
      if (id) { if (!add.has(id)) matched++; add.add(id) }
      else if (receivedSns.has(key)) already.push(w)
      else notFound.push(w)
    }
    setBatch(add)
    setPaste('')
    const parts = [`Added ${matched} unit${matched === 1 ? '' : 's'}`]
    if (already.length) parts.push(`${already.length} already received`)
    if (notFound.length) parts.push(`${notFound.length} not on this order: ${notFound.slice(0, 8).join(', ')}${notFound.length > 8 ? '…' : ''}`)
    setPasteMsg(parts.join(' · '))
  }
  const addAllRemaining = () => setBatch(new Set(unreceived.map(i => i.id)))
  const clearBatch = () => { setBatch(new Set()); setPaste(''); setPasteMsg(null) }
  const removeFromBatch = (id: string) => setBatch(prev => { const n = new Set(prev); n.delete(id); return n })

  const [locationId, setLocationId] = useState('')
  const [busy, setBusy] = useState(false)
  // Per-item form: default REPAIRED (most units get serviced), cost prefilled.
  const [form, setForm] = useState<Record<string, { status: 'REPAIRED' | 'REFUSED'; cost: string; note: string }>>({})
  // Ensure every batched unit has a form entry (without clobbering existing edits).
  useEffect(() => {
    setForm(prev => {
      const next = { ...prev }
      for (const it of targets) {
        if (!next[it.id]) next[it.id] = { status: 'REPAIRED', cost: it.repairCost != null ? String(it.repairCost) : '', note: '' }
      }
      return next
    })
  }, [targets])
  const setItem = (id: string, patch: Partial<{ status: 'REPAIRED' | 'REFUSED'; cost: string; note: string }>) =>
    setForm(prev => ({ ...prev, [id]: { ...prev[id], ...patch } }))

  const repairedCount = targets.filter(t => form[t.id]?.status === 'REPAIRED').length
  const refusedCount = targets.length - repairedCount

  async function submit() {
    if (!locationId) { toast.error('Choose a destination location'); return }
    setBusy(true)
    try {
      const payload = {
        locationId,
        items: targets.map(t => {
          const f = form[t.id] ?? { status: 'REPAIRED' as const, cost: '', note: '' }
          return {
            itemId: t.id,
            status: f.status,
            repairSummary: f.note.trim() || undefined,
            repairCost: f.status === 'REPAIRED' && f.cost !== '' ? Number(f.cost) : undefined,
          }
        }),
      }
      const r = await api(`/api/repair-orders/${orderId}/receive`, 'POST', payload)
      toast.success(`Received ${r.received} unit${r.received !== 1 ? 's' : ''} into ${r.locationName}${r.allReceived ? ' — order completed' : ''}`)
      onDone()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Receive failed') } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white dark:bg-gray-900 rounded-lg shadow-xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-y-auto md:overflow-visible" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b dark:border-gray-700">
          <CheckCircle2 size={16} className="text-emerald-600" />
          <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100">Receive {targets.length} unit{targets.length !== 1 ? 's' : ''}</h3>
          <button onClick={onClose} className="ml-auto text-gray-400 hover:text-gray-600"><X size={17} /></button>
        </div>

        <div className="px-4 py-3 border-b dark:border-gray-700 flex items-end gap-3 flex-wrap">
          <div className="w-full md:w-auto">
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Move units to <span className="text-red-500">*</span></label>
            <select className={clsx(inputCls, 'md:min-w-[240px]')} value={locationId} onChange={e => setLocationId(e.target.value)}>
              <option value="">Select destination location…</option>
              {locs.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </div>
          <div className="text-xs text-gray-500 pb-2">
            <span className="text-emerald-600 font-medium">{repairedCount} repaired</span>
            {refusedCount > 0 && <> · <span className="text-red-600 font-medium">{refusedCount} refused</span></>}
          </div>
        </div>

        {/* Paste the serials the vendor sent back in this batch (partial shipments
            are received separately — remaining units stay on the order). */}
        <div className="px-4 py-3 border-b dark:border-gray-700 space-y-2">
          <label className="block text-[11px] font-medium text-gray-500">Paste the serials in this shipment (one per line / comma-separated)</label>
          <div className="flex flex-wrap md:flex-nowrap items-start gap-2">
            <textarea rows={2} value={paste} onChange={e => setPaste(e.target.value)} placeholder="Serial numbers received in this batch…" className={clsx(inputCls, 'flex-1 min-w-full md:min-w-0 font-mono text-xs')} />
            <div className="flex flex-wrap md:flex-col gap-1.5">
              <button onClick={loadPasted} disabled={!paste.trim()} className="h-8 px-3 rounded-md bg-amazon-blue text-white text-xs font-medium disabled:opacity-50 whitespace-nowrap">Load serials</button>
              <button onClick={addAllRemaining} disabled={unreceived.length === 0} className="h-7 px-3 rounded-md border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 text-[11px] disabled:opacity-50 whitespace-nowrap">Add all remaining ({unreceived.length})</button>
            </div>
          </div>
          {pasteMsg && <p className="text-[11px] text-gray-500">{pasteMsg}</p>}
          <div className="text-[11px] text-gray-400">
            {targets.length} in this batch · {unreceived.length} awaiting receipt
            {targets.length > 0 && <button onClick={clearBatch} className="ml-2 text-gray-500 hover:text-red-600 underline">clear</button>}
          </div>
        </div>

        <div className="overflow-auto flex-1 min-h-[240px] md:min-h-0">
          {targets.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-gray-400">
              {unreceived.length === 0
                ? 'All units on this order are already received.'
                : 'Paste the serials in this shipment above to build this receiving batch.'}
            </div>
          ) : (
            <table className="w-full min-w-[720px] md:min-w-0 text-sm">
              <thead className="bg-gray-50 dark:bg-gray-800 text-gray-500 text-xs sticky top-0">
                <tr>
                  <th className="text-left px-3 py-2">Serial · SKU</th>
                  <th className="text-left px-3 py-2">Repair Type</th>
                  <th className="text-left px-3 py-2 w-44">Outcome</th>
                  <th className="text-right px-3 py-2 w-24">Cost ($)</th>
                  <th className="text-left px-3 py-2">Reason / notes</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {targets.map(it => {
                  const f = form[it.id] ?? { status: 'REPAIRED' as const, cost: it.repairCost != null ? String(it.repairCost) : '', note: '' }
                  return (
                    <tr key={it.id}>
                      <td className="px-3 py-1.5">
                        <div className="font-mono text-xs text-gray-700 dark:text-gray-300">{it.serialNumber}</div>
                        <div className="text-[10px] text-gray-400">{it.sku ?? '—'}</div>
                      </td>
                      <td className="px-3 py-1.5 text-xs text-gray-600 dark:text-gray-300">{it.repairTypeName ?? '—'}</td>
                      <td className="px-3 py-1.5">
                        <div className="inline-flex rounded-md border border-gray-200 dark:border-gray-700 overflow-hidden text-[11px] font-medium">
                          <button onClick={() => setItem(it.id, { status: 'REPAIRED' })} className={clsx('px-3 py-2 md:px-2 md:py-1', f.status === 'REPAIRED' ? 'bg-emerald-600 text-white' : 'bg-white dark:bg-gray-800 text-gray-600 hover:bg-gray-50')}>Repaired</button>
                          <button onClick={() => setItem(it.id, { status: 'REFUSED' })} className={clsx('px-3 py-2 md:px-2 md:py-1', f.status === 'REFUSED' ? 'bg-red-600 text-white' : 'bg-white dark:bg-gray-800 text-gray-600 hover:bg-gray-50')}>Refused</button>
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {f.status === 'REPAIRED'
                          ? <input type="number" step="0.01" min="0" value={f.cost} onChange={e => setItem(it.id, { cost: e.target.value })} className={clsx(inputCls, 'w-20 text-right')} placeholder="0.00" />
                          : <span className="text-gray-300 text-xs">—</span>}
                      </td>
                      <td className="px-3 py-1.5">
                        <input value={f.note} onChange={e => setItem(it.id, { note: e.target.value })} placeholder={f.status === 'REFUSED' ? 'Why refused?' : 'Optional'} className={clsx(inputCls, 'w-full')} />
                      </td>
                      <td className="px-2 py-1.5 text-center">
                        <button onClick={() => removeFromBatch(it.id)} title="Remove from this batch" className="p-1.5 md:p-0 text-gray-300 hover:text-red-500"><X size={14} /></button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex items-center gap-2 px-4 py-3 border-t dark:border-gray-700">
          <button onClick={onClose} className="h-9 px-4 rounded-md border border-gray-300 dark:border-gray-600 text-sm text-gray-600 dark:text-gray-300">Cancel</button>
          <button onClick={submit} disabled={busy || targets.length === 0 || !locationId} className="ml-auto h-9 px-4 rounded-md bg-emerald-600 text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Receive {targets.length} unit{targets.length !== 1 ? 's' : ''}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Vendors tab ────────────────────────────────────────────────────────────
function VendorsTab() {
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [locs, setLocs] = useState<LocOption[]>([])
  const emptyForm = { companyName: '', email: '', phone: '', address1: '', address2: '', city: '', state: '', postal: '', repairLocationId: '' }
  const [form, setForm] = useState<any>({ ...emptyForm })
  const [busy, setBusy] = useState(false)
  const load = () => api('/api/repair-vendors').then(setVendors).catch(() => {})
  useEffect(() => {
    load()
    // Flatten warehouses → locations for the "In Repair" location picker.
    api('/api/warehouses').then((d: { data: { name: string; locations: { id: string; name: string }[] }[] }) => {
      const flat: LocOption[] = []
      for (const w of d.data ?? []) for (const l of w.locations ?? []) flat.push({ id: l.id, label: `${w.name} — ${l.name}` })
      setLocs(flat)
    }).catch(() => {})
  }, [])
  async function add() {
    if (!form.companyName.trim()) { toast.error('Company name required'); return }
    setBusy(true)
    try { await api('/api/repair-vendors', 'POST', form); setForm({ ...emptyForm }); load() }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setBusy(false) }
  }
  async function del(id: string) { if (!confirm('Delete vendor?')) return; try { await api(`/api/repair-vendors/${id}`, 'DELETE'); load() } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } }
  async function setLocation(id: string, repairLocationId: string) {
    setVendors(vs => vs.map(v => v.id === id ? { ...v, repairLocationId: repairLocationId || null } : v))
    try { await api(`/api/repair-vendors/${id}`, 'PATCH', { repairLocationId }); toast.success('Repair location updated') }
    catch (e) { toast.error(e instanceof Error ? e.message : 'Failed'); load() }
  }

  // Inline edit of a vendor's details / shipping address.
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<any>({})
  const [savingEdit, setSavingEdit] = useState(false)
  function startEdit(v: Vendor) {
    setEditingId(v.id)
    setEditForm({
      companyName: v.companyName ?? '', email: v.email ?? '', phone: v.phone ?? '',
      address1: v.address1 ?? '', address2: v.address2 ?? '', city: v.city ?? '', state: v.state ?? '', postal: v.postal ?? '',
    })
  }
  async function saveEdit() {
    if (!editForm.companyName?.trim()) { toast.error('Company name required'); return }
    setSavingEdit(true)
    try {
      await api(`/api/repair-vendors/${editingId}`, 'PATCH', editForm)
      setEditingId(null); toast.success('Vendor updated'); load()
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } finally { setSavingEdit(false) }
  }

  return (
    <div className="space-y-4 max-w-3xl">
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3 grid grid-cols-1 md:grid-cols-3 gap-2">
        <input className={inputCls} placeholder="Company name *" value={form.companyName} onChange={e => setForm({ ...form, companyName: e.target.value })} />
        <input className={inputCls} placeholder="Email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
        <input className={inputCls} placeholder="Phone" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
        <input className={clsx(inputCls, 'md:col-span-3')} placeholder="Address line 1 (for labels)" value={form.address1} onChange={e => setForm({ ...form, address1: e.target.value })} />
        <input className={clsx(inputCls, 'md:col-span-3')} placeholder="Address line 2 (suite, unit, etc.)" value={form.address2} onChange={e => setForm({ ...form, address2: e.target.value })} />
        <input className={inputCls} placeholder="City" value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} />
        <input className={inputCls} placeholder="State" value={form.state} onChange={e => setForm({ ...form, state: e.target.value })} />
        <input className={inputCls} placeholder="ZIP" value={form.postal} onChange={e => setForm({ ...form, postal: e.target.value })} />
        <div className="md:col-span-2">
          <select className={clsx(inputCls, 'w-full')} value={form.repairLocationId} onChange={e => setForm({ ...form, repairLocationId: e.target.value })}>
            <option value="">In-repair location (optional)…</option>
            {locs.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
          </select>
        </div>
        <button onClick={add} disabled={busy} className="h-8 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5 justify-center"><Plus size={14} /> Add vendor</button>
      </div>
      <p className="text-[11px] text-gray-400 -mt-2">The <strong>in-repair location</strong> is where a unit is moved when it&apos;s shipped to this vendor, so inventory reflects it&apos;s out for repair.</p>
      <div className="border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-800">
        {vendors.length === 0 ? <div className="px-3 py-4 text-center text-sm text-gray-400">No vendors yet.</div>
          : vendors.map(v => (
            editingId === v.id ? (
              <div key={v.id} className="px-3 py-3 bg-gray-50 dark:bg-gray-800/40">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <input className={inputCls} placeholder="Company name *" value={editForm.companyName} onChange={e => setEditForm({ ...editForm, companyName: e.target.value })} />
                  <input className={inputCls} placeholder="Email" value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} />
                  <input className={inputCls} placeholder="Phone" value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} />
                  <input className={clsx(inputCls, 'md:col-span-3')} placeholder="Address line 1 (for labels)" value={editForm.address1} onChange={e => setEditForm({ ...editForm, address1: e.target.value })} />
                  <input className={clsx(inputCls, 'md:col-span-3')} placeholder="Address line 2 (suite, unit, etc.)" value={editForm.address2} onChange={e => setEditForm({ ...editForm, address2: e.target.value })} />
                  <input className={inputCls} placeholder="City" value={editForm.city} onChange={e => setEditForm({ ...editForm, city: e.target.value })} />
                  <input className={inputCls} placeholder="State" value={editForm.state} onChange={e => setEditForm({ ...editForm, state: e.target.value })} />
                  <input className={inputCls} placeholder="ZIP" value={editForm.postal} onChange={e => setEditForm({ ...editForm, postal: e.target.value })} />
                </div>
                <div className="flex items-center gap-2 mt-2">
                  <button onClick={saveEdit} disabled={savingEdit} className="h-8 px-4 rounded-md bg-amazon-blue text-white text-xs font-medium disabled:opacity-50 inline-flex items-center gap-1.5">
                    {savingEdit ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Save
                  </button>
                  <button onClick={() => setEditingId(null)} className="h-8 px-3 rounded-md border border-gray-300 dark:border-gray-600 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700">Cancel</button>
                </div>
              </div>
            ) : (
            <div key={v.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="font-medium text-gray-800 dark:text-gray-200 min-w-[120px]">{v.companyName}</span>
              <span className="text-gray-400 text-xs">{[v.address1, v.city, v.state, v.postal].filter(Boolean).join(', ') || 'No address'}</span>
              <label className="ml-auto flex items-center gap-1.5 text-xs text-gray-500">
                <MapPin size={12} className="text-gray-400" />
                <select className="h-7 rounded border border-gray-300 dark:border-gray-600 dark:bg-gray-800 px-1.5 text-xs max-w-[180px]"
                  value={v.repairLocationId ?? ''} onChange={e => setLocation(v.id, e.target.value)}>
                  <option value="">— In-repair location —</option>
                  {locs.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
                </select>
              </label>
              <button onClick={() => startEdit(v)} title="Edit vendor" className="text-gray-300 hover:text-amazon-blue"><Pencil size={14} /></button>
              <button onClick={() => del(v.id)} title="Delete vendor" className="text-gray-300 hover:text-red-500"><Trash2 size={14} /></button>
            </div>
            )
          ))}
      </div>
    </div>
  )
}

// ─── Repair Types tab ───────────────────────────────────────────────────────
function TypesTab() {
  const [types, setTypes] = useState<RepairType[]>([])
  const [name, setName] = useState('')
  const load = () => api('/api/repair-types').then(setTypes).catch(() => {})
  useEffect(() => { load() }, [])
  async function add() { if (!name.trim()) return; try { await api('/api/repair-types', 'POST', { name }); setName(''); load() } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } }
  async function del(id: string) { try { await api(`/api/repair-types/${id}`, 'DELETE'); load() } catch (e) { toast.error(e instanceof Error ? e.message : 'Failed') } }
  return (
    <div className="max-w-md space-y-3">
      <div className="flex gap-2">
        <input className={inputCls} placeholder="New repair type (e.g. Polishing)" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add() }} />
        <button onClick={add} className="h-8 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium inline-flex items-center gap-1.5 shrink-0"><Plus size={14} /> Add</button>
      </div>
      <div className="border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-800">
        {types.length === 0 ? <div className="px-3 py-4 text-center text-sm text-gray-400">No repair types yet.</div>
          : types.map(t => (
            <div key={t.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="text-gray-800 dark:text-gray-200">{t.name}</span>
              <button onClick={() => del(t.id)} className="ml-auto text-gray-300 hover:text-red-500"><Trash2 size={14} /></button>
            </div>
          ))}
      </div>
    </div>
  )
}
