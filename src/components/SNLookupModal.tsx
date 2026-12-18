'use client'
import { useState, useEffect, useRef } from 'react'
import { AlertCircle, X, Package, Hash, Clock, ShoppingCart, Search, ArrowRightLeft, Tag, Printer, Unlock, StickyNote, Pencil, Loader2 } from 'lucide-react'
// Hash is already imported above and reused for the TRG ID badge.
import GradeBadge from '@/components/GradeBadge'
import { jsPDF } from 'jspdf'
import QRCode from 'qrcode'
import { drawSerialLabel } from '@/lib/print-serial-labels'

// ─── Types ────────────────────────────────────────────────────────────────────

interface HistoryEvent {
  id:            string
  eventType:     string
  createdAt:     string
  notes:         string | null
  receipt:       { id: string; receivedAt: string } | null
  purchaseOrder: { id: string; poNumber: number; vendor: { name: string } } | null
  order:         { id: string; olmNumber: number | null; amazonOrderId: string; orderSource: string; shipToName: string | null; shipToCity: string | null; shipToState: string | null; orderTotal: string | null; currency: string | null; label: { trackingNumber: string; carrier: string | null; serviceCode: string | null; shipmentCost: string | null } | null } | null
  salesOrder:    { id: string; orderNumber: string; shipCarrier: string | null; shipTracking: string | null; shippingCost: string | null; total: string | null; customer: { companyName: string } | null } | null
  location:      { name: string; warehouse: { name: string } } | null
  fromLocation:  { name: string; warehouse: { name: string } } | null
  fromProduct:   { id: string; description: string; sku: string } | null
  toProduct:     { id: string; description: string; sku: string } | null
}

interface LookupSerial {
  id:           string
  serialNumber: string
  status:       string
  binLocation:  string | null
  unitCost:     number | null
  unlockCode:   string | null
  trgId:        string | null
  note:         string | null
  product:      { description: string; sku: string; kitInstruction?: { instructions: string | null } | null }
  grade:        { id: string; grade: string } | null
  location:     { name: string; warehouse: { name: string } }
  history: HistoryEvent[]
  /** Set while the unit is out at a repair vendor and not yet received back
   *  through its repair order's Receive Units (movement-locked). */
  repairLock?:  RepairLockInfo | null
}

interface RepairLockInfo { repairOrderId: string; orderNumber: number; vendorName: string | null }

interface WarehouseWithLocations {
  id: string
  name: string
  locations: { id: string; name: string }[]
}

interface PartialMatch {
  id:           string
  serialNumber: string
  status:       string
  product:      { description: string; sku: string; kitInstruction?: { instructions: string | null } | null }
  grade:        { id: string; grade: string } | null
  location:     { name: string; warehouse: { name: string } }
  repairLock?:  RepairLockInfo | null
}

// ─── Constants ────────────────────────────────────────────────────────────────

const STATUS_LABEL: Record<string, string> = {
  IN_STOCK:     'In Stock',
  OUT_OF_STOCK: 'Out of Stock',
}
const STATUS_COLOR: Record<string, string> = {
  IN_STOCK:     'bg-green-100 text-green-700',
  OUT_OF_STOCK: 'bg-gray-100 text-gray-500',
}
/** Status badge — a unit out at the repair vendor (not yet received back
 *  through its repair order) shows a blue "At Repair Vendor" badge instead of
 *  the normal status. */
function statusBadge(s: { status: string; repairLock?: RepairLockInfo | null }) {
  if (s.repairLock) return { label: 'At Repair Vendor', color: 'bg-blue-100 text-blue-700' }
  return { label: STATUS_LABEL[s.status] ?? s.status, color: STATUS_COLOR[s.status] ?? 'bg-gray-100 text-gray-500' }
}
function repairLockTitle(l: RepairLockInfo) {
  return `On RO-${String(l.orderNumber).padStart(4, '0')}${l.vendorName ? ` at ${l.vendorName}` : ''} — can't be moved until received back in through the repair order`
}
const EVENT_LABEL: Record<string, string> = {
  PO_RECEIPT:     'PO Receipt',
  LOCATION_MOVE:  'Location Move',
  SKU_CONVERSION: 'SKU Conversion',
  SALE:           'Sale',
  ASSIGNED:       'Assigned',
  UNASSIGNED:     'Unassigned',
  BIN_ASSIGNED:   'Bin Location Assigned',
  NOTE_ADDED:     'Serial Note Populated',
  MANUAL_ADD:     'Manual Inventory Add',
  MANUAL_REMOVE:  'Manual Inventory Remove',
  REPAIR_SHIPPED: 'Shipped to Repair Vendor',
  REPAIR_RETURNED: 'Returned from Repair Vendor',
  DIAGNOSTIC_SCAN: 'Diagnostics Check',
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function SNLookupModal({ onClose, initialQuery }: { onClose: () => void; initialQuery?: string }) {
  const [query,    setQuery]    = useState(initialQuery ?? '')
  const [result,   setResult]   = useState<LookupSerial | null>(null)
  const [matches,  setMatches]  = useState<PartialMatch[]>([])
  const [loading,  setLoading]  = useState(false)
  const [err,      setErr]      = useState('')

  const inputRef = useRef<HTMLInputElement>(null)
  // Rendered QR codes for the label preview (mirror the printed label).
  const [trgQr, setTrgQr] = useState<string | null>(null)
  const [serialQr, setSerialQr] = useState<string | null>(null)
  // Inline serial-note editing.
  const [editingNote, setEditingNote] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [savingNote, setSavingNote] = useState(false)
  // Inline "move serial" to another location (in-stock serials only).
  const [warehouses, setWarehouses] = useState<WarehouseWithLocations[]>([])
  const [moving, setMoving] = useState(false)          // picker open
  const [moveWarehouseId, setMoveWarehouseId] = useState('')
  const [moveLocationId, setMoveLocationId] = useState('')
  const [moveSaving, setMoveSaving] = useState(false)

  useEffect(() => { inputRef.current?.focus() }, [])

  // Warehouses + their locations for the move destination picker.
  useEffect(() => {
    fetch('/api/warehouses')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.data) setWarehouses(d.data) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    const trg = result?.trgId?.trim()
    if (!trg) { setTrgQr(null); return }
    let cancelled = false
    QRCode.toDataURL(trg, { margin: 0, width: 120 })
      .then(url => { if (!cancelled) setTrgQr(url) })
      .catch(() => { if (!cancelled) setTrgQr(null) })
    return () => { cancelled = true }
  }, [result?.trgId])

  // Serial QR for the preview (the printed label encodes the serial as a QR).
  useEffect(() => {
    const sn = result?.serialNumber
    if (!sn) { setSerialQr(null); return }
    let cancelled = false
    QRCode.toDataURL(sn, { margin: 0, width: 160 })
      .then(url => { if (!cancelled) setSerialQr(url) })
      .catch(() => { if (!cancelled) setSerialQr(null) })
    return () => { cancelled = true }
  }, [result?.serialNumber])

  // Auto-search if initialQuery provided
  useEffect(() => {
    if (initialQuery?.trim()) {
      handleSearch(initialQuery.trim())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function printLabel() {
    if (!result) return

    // Label size: DYMO 30334 = 2.25" x 1.25"
    const W = 2.25 * 72  // points
    const H = 1.25 * 72  // points
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [H, W] })

    // Shared renderer (adds the TRG QR when a TRG ID is present).
    await drawSerialLabel(doc, {
      serialNumber: result.serialNumber,
      sku: result.product.sku,
      grade: result.grade?.grade ?? null,
      trgId: result.trgId,
      kitInstructions: result.product.kitInstruction?.instructions ?? null,
    })

    // Open print dialog
    const pdfBlob = doc.output('blob')
    const url = URL.createObjectURL(pdfBlob)
    const printWindow = window.open(url, '_blank')
    if (printWindow) {
      printWindow.onload = () => {
        printWindow.print()
      }
    }
  }

  async function saveNote() {
    if (!result) return
    setSavingNote(true)
    try {
      const res = await fetch('/api/serial-search/note', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: result.id, note: noteDraft }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? 'Failed to save note')
      setEditingNote(false)
      // Re-fetch so the updated note + the new NOTE_ADDED history event show.
      await handleSearch(result.serialNumber)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save note')
    } finally {
      setSavingNote(false)
    }
  }

  async function moveSerial() {
    if (!result || !moveLocationId) return
    setMoveSaving(true)
    setErr('')
    try {
      const res = await fetch('/api/serials/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: [result.id], locationId: moveLocationId }),
      })
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? 'Failed to move serial')
      setMoving(false)
      setMoveWarehouseId('')
      setMoveLocationId('')
      // Re-fetch so the new location + LOCATION_MOVE history event show.
      await handleSearch(result.serialNumber)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to move serial')
    } finally {
      setMoveSaving(false)
    }
  }

  async function handleSearch(sn?: string) {
    const val = (sn ?? query).trim()
    if (!val) return
    setLoading(true)
    setErr('')
    setResult(null)
    setMatches([])
    try {
      const res  = await fetch(`/api/serials/lookup?sn=${encodeURIComponent(val)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Lookup failed')
      if (data.matches) {
        // Multiple partial matches — show list
        setMatches(data.matches)
      } else {
        // Single/exact match — show detail
        setResult(data)
      }
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Lookup failed')
    } finally {
      setLoading(false)
    }
  }

  async function selectMatch(id: string) {
    setLoading(true)
    setErr('')
    setMatches([])
    try {
      // Fetch the selected serial by exact serial number
      const match = matches.find(m => m.id === id)
      if (!match) return
      const res = await fetch(`/api/serials/lookup?sn=${encodeURIComponent(match.serialNumber)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Lookup failed')
      if (data.matches) {
        // Shouldn't happen with exact SN, but handle gracefully
        setResult(data.matches[0])
      } else {
        setResult(data)
      }
      setQuery(match.serialNumber)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Lookup failed')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-white rounded-xl shadow-2xl w-[560px] max-h-[85vh] flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
          <div className="flex items-center gap-2">
            <Search size={15} className="text-amazon-blue" />
            <h2 className="text-sm font-semibold text-gray-900">Serial Number Lookup</h2>
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={16} />
          </button>
        </div>

        {/* Search bar */}
        <div className="px-5 py-4 border-b shrink-0">
          <div className="flex gap-2">
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={e => { setQuery(e.target.value); setErr(''); setResult(null); setMatches([]) }}
              onKeyDown={e => { if (e.key === 'Enter') handleSearch() }}
              placeholder="Enter or scan a serial number…"
              className="flex-1 h-10 rounded-md border border-gray-300 px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amazon-blue"
            />
            <button
              type="button"
              onClick={() => handleSearch()}
              disabled={loading || !query.trim()}
              className="h-10 px-5 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90 disabled:opacity-50 flex items-center gap-1.5"
            >
              <Search size={14} />
              {loading ? 'Searching…' : 'Search'}
            </button>
          </div>
        </div>

        {/* Results */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {!result && !err && !loading && matches.length === 0 && (
            <div className="py-12 text-center">
              <Hash size={32} className="mx-auto text-gray-200 mb-3" />
              <p className="text-sm text-gray-400">Enter a full or partial serial number to search</p>
            </div>
          )}

          {matches.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                {matches.length} match{matches.length !== 1 ? 'es' : ''} found
              </p>
              <div className="space-y-1">
                {matches.map(m => (
                  <button
                    key={m.id}
                    onClick={() => selectMatch(m.id)}
                    className="w-full text-left rounded-lg border border-gray-200 hover:border-amazon-blue hover:bg-blue-50/50 px-3 py-2.5 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-bold font-mono text-gray-900 truncate">{m.serialNumber}</p>
                        <p className="text-xs text-gray-500 truncate">{m.product.sku} · {m.product.description}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {m.grade && <GradeBadge grade={m.grade.grade} size="xs" />}
                        <span className={`text-[10px] font-semibold rounded-full px-2 py-0.5 ${statusBadge(m).color}`}
                          title={m.repairLock ? repairLockTitle(m.repairLock) : undefined}>
                          {statusBadge(m).label}
                        </span>
                      </div>
                    </div>
                    <p className="text-[10px] text-gray-400 mt-0.5">{m.location.warehouse.name} / {m.location.name}</p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {err && (
            <div className="py-10 text-center">
              <AlertCircle size={28} className="mx-auto text-red-300 mb-2" />
              <p className="text-sm font-medium text-red-600">{err}</p>
              <button type="button" onClick={() => { setErr(''); inputRef.current?.focus() }}
                className="mt-3 text-xs text-amazon-blue hover:underline">
                Try another serial number
              </button>
            </div>
          )}

          {result && (
            <div className="space-y-4">
              {/* Serial summary card */}
              <div className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-base font-bold font-mono text-gray-900">{result.serialNumber}</p>
                    <p className="text-sm font-medium text-gray-700 mt-0.5">{result.product.description}</p>
                    <p className="text-xs font-mono text-gray-400">{result.product.sku}</p>
                  </div>
                  <span className={`shrink-0 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold mt-0.5 ${statusBadge(result).color}`}
                    title={result.repairLock ? repairLockTitle(result.repairLock) : undefined}>
                    {statusBadge(result).label}
                  </span>
                </div>
                {result.grade && (
                  <div className="pl-0.5"><GradeBadge grade={result.grade.grade} /></div>
                )}
                <div className="flex items-center gap-1.5 text-xs text-gray-500 pt-1 border-t border-gray-200">
                  <Package size={11} className="shrink-0" />
                  Current location:
                  <span className="font-medium text-gray-700">
                    {result.location.warehouse.name} / {result.location.name}
                  </span>
                  {result.status === 'IN_STOCK' && result.repairLock && (
                    <span className="ml-auto text-[11px] text-blue-600" title={repairLockTitle(result.repairLock)}>
                      Locked — receive back through RO-{String(result.repairLock.orderNumber).padStart(4, '0')}
                    </span>
                  )}
                  {result.status === 'IN_STOCK' && !result.repairLock && !moving && (
                    <button
                      onClick={() => {
                        setMoving(true)
                        setMoveWarehouseId(warehouses.find(w => w.locations.some(l => l.name === result.location.name))?.id ?? '')
                        setMoveLocationId('')
                      }}
                      className="ml-auto inline-flex items-center gap-1 h-6 px-2 rounded-md border border-indigo-200 bg-indigo-50 text-indigo-600 text-[11px] font-medium hover:bg-indigo-100"
                      title="Move this serial to another location"
                    >
                      <ArrowRightLeft size={11} /> Move
                    </button>
                  )}
                </div>

                {/* Inline move picker — in-stock serials only. */}
                {moving && (
                  <div className="rounded-md border border-indigo-200 bg-indigo-50/50 p-2.5 space-y-2">
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Move to</p>
                    <div className="flex items-center gap-2">
                      <select
                        value={moveWarehouseId}
                        onChange={e => { setMoveWarehouseId(e.target.value); setMoveLocationId('') }}
                        className="flex-1 h-8 rounded border border-gray-300 px-2 text-xs bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      >
                        <option value="">Warehouse…</option>
                        {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                      </select>
                      <select
                        value={moveLocationId}
                        onChange={e => setMoveLocationId(e.target.value)}
                        disabled={!moveWarehouseId}
                        className="flex-1 h-8 rounded border border-gray-300 px-2 text-xs bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-gray-100"
                      >
                        <option value="">Location…</option>
                        {(warehouses.find(w => w.id === moveWarehouseId)?.locations ?? []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={moveSerial}
                        disabled={!moveLocationId || moveSaving}
                        className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md bg-indigo-600 text-white text-xs font-medium disabled:opacity-50 hover:bg-indigo-700"
                      >
                        {moveSaving ? <Loader2 size={12} className="animate-spin" /> : <ArrowRightLeft size={12} />} Move
                      </button>
                      <button onClick={() => { setMoving(false); setMoveLocationId('') }} disabled={moveSaving} className="h-7 px-3 rounded-md border border-gray-300 text-gray-600 text-xs">Cancel</button>
                    </div>
                  </div>
                )}
                <p className="text-xs text-gray-500 pl-0.5">
                  Bin: <span className="font-mono font-medium text-gray-700">{result.binLocation ?? '—'}</span>
                </p>
                {result.unlockCode && (
                  <div className="pl-0.5">
                    <span className="inline-flex items-center gap-1.5 bg-violet-50 text-violet-700 border border-violet-200 text-sm px-2.5 py-1 rounded-lg"
                      title="Device unlock code / passcode">
                      <Unlock size={12} className="text-violet-500" />
                      <span className="font-semibold">Unlock Code:</span>
                      <span className="font-mono font-semibold">{result.unlockCode}</span>
                    </span>
                  </div>
                )}
                {result.trgId && (
                  <div className="pl-0.5">
                    <span className="inline-flex items-center gap-1.5 bg-sky-50 text-sky-700 border border-sky-200 text-sm px-2.5 py-1 rounded-lg"
                      title="TRG ID">
                      <Hash size={12} className="text-sky-500" />
                      <span className="font-semibold">TRG ID:</span>
                      <span className="font-mono font-semibold">{result.trgId}</span>
                    </span>
                  </div>
                )}
                <div className="pl-0.5 pt-1">
                  <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono font-semibold text-sm px-2.5 py-1 rounded-lg"
                    title="Unit cost of this serial">
                    <Tag size={12} className="text-emerald-500" />
                    {result.unitCost != null ? `$${result.unitCost.toFixed(2)}` : '—'}
                  </span>
                </div>

                {/* Serial note — editable; each change is logged to history. */}
                <div className="pl-0.5 pt-1">
                  {editingNote ? (
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[11px] font-semibold text-gray-500 flex items-center gap-1"><StickyNote size={12} className="text-amber-500" /> Note</label>
                      <textarea
                        value={noteDraft}
                        onChange={e => setNoteDraft(e.target.value)}
                        rows={2}
                        autoFocus
                        placeholder="Add a note for this serial…"
                        className="w-full text-sm rounded-md border border-gray-300 px-2 py-1 focus:outline-none focus:ring-1 focus:ring-amazon-blue"
                      />
                      <div className="flex items-center gap-2">
                        <button onClick={saveNote} disabled={savingNote} className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md bg-amazon-blue text-white text-xs font-medium disabled:opacity-50">
                          {savingNote && <Loader2 size={12} className="animate-spin" />} Save
                        </button>
                        <button onClick={() => setEditingNote(false)} disabled={savingNote} className="h-7 px-3 rounded-md border border-gray-300 text-gray-600 text-xs">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setNoteDraft(result.note ?? ''); setEditingNote(true) }}
                      title="Click to edit note"
                      className="inline-flex items-start gap-1.5 text-left bg-amber-50 text-amber-800 border border-amber-200 text-sm px-2.5 py-1 rounded-lg hover:bg-amber-100 max-w-full"
                    >
                      <StickyNote size={12} className="text-amber-500 mt-0.5 shrink-0" />
                      <span className="font-semibold shrink-0">Note:</span>
                      <span className="whitespace-pre-wrap break-words">
                        {result.note ?? <span className="italic font-normal text-amber-500/70">none — click to add</span>}
                      </span>
                      <Pencil size={11} className="text-amber-400 mt-0.5 shrink-0" />
                    </button>
                  )}
                </div>
              </div>

              {/* History timeline */}
              <div>
                <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide flex items-center gap-1.5 mb-3">
                  <Clock size={11} /> History ({result.history.length} event{result.history.length !== 1 ? 's' : ''})
                </p>

                {result.history.length === 0 ? (
                  <p className="text-xs text-gray-400 italic">No history recorded for this serial number</p>
                ) : (
                  <div className="space-y-2">
                    {result.history.map((event, ei) => (
                      <div key={event.id} className="relative pl-5">
                        {ei < result.history.length - 1 && (
                          <span className="absolute left-[8px] top-5 bottom-0 w-px bg-gray-200" />
                        )}
                        <span className="absolute left-0.5 top-1.5 w-3.5 h-3.5 rounded-full bg-white border-2 border-amazon-blue flex items-center justify-center">
                          <span className="w-1.5 h-1.5 rounded-full bg-amazon-blue" />
                        </span>

                        <div className="bg-white rounded-md border border-gray-200 px-3 py-2.5">
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            {event.eventType === 'LOCATION_MOVE' ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 px-2 py-0.5 text-xs font-medium">
                                <ArrowRightLeft size={10} />
                                Location Move
                              </span>
                            ) : event.eventType === 'SKU_CONVERSION' ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 text-purple-700 border border-purple-200 px-2 py-0.5 text-xs font-medium">
                                <Tag size={10} />
                                SKU Conversion
                              </span>
                            ) : event.eventType === 'SALE' ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 text-orange-700 border border-orange-200 px-2 py-0.5 text-xs font-medium">
                                <ShoppingCart size={10} />
                                Sale
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 text-xs font-medium">
                                {EVENT_LABEL[event.eventType] ?? event.eventType}
                              </span>
                            )}
                            <span className="text-xs text-gray-400 shrink-0">
                              {new Date(event.createdAt).toLocaleString('en-US', {
                                month: 'short', day: 'numeric', year: 'numeric',
                                hour: 'numeric', minute: '2-digit',
                              })}
                            </span>
                          </div>
                          <div className="space-y-0.5 text-xs text-gray-600">
                            {event.eventType === 'LOCATION_MOVE' ? (
                              <>
                                {event.fromLocation && (
                                  <p>
                                    <span className="text-gray-400">From:</span>{' '}
                                    <span className="font-medium text-gray-800">
                                      {event.fromLocation.warehouse.name} / {event.fromLocation.name}
                                    </span>
                                  </p>
                                )}
                                {event.location && (
                                  <p>
                                    <span className="text-gray-400">To:</span>{' '}
                                    <span className="font-medium text-gray-800">
                                      {event.location.warehouse.name} / {event.location.name}
                                    </span>
                                  </p>
                                )}
                              </>
                            ) : event.eventType === 'SKU_CONVERSION' ? (
                              <>
                                {event.fromProduct && (
                                  <p>
                                    <span className="text-gray-400">From:</span>{' '}
                                    <span className="font-mono font-medium text-gray-800">{event.fromProduct.sku}</span>
                                    <span className="text-gray-400"> · {event.fromProduct.description}</span>
                                  </p>
                                )}
                                {event.toProduct && (
                                  <p>
                                    <span className="text-gray-400">To:</span>{' '}
                                    <span className="font-mono font-medium text-gray-800">{event.toProduct.sku}</span>
                                    <span className="text-gray-400"> · {event.toProduct.description}</span>
                                  </p>
                                )}
                              </>
                            ) : event.eventType === 'SALE' ? (
                              <>
                                {event.salesOrder ? (
                                  <>
                                    <p>
                                      <span className="text-gray-400">Wholesale Order:</span>{' '}
                                      <span className="font-semibold font-mono text-gray-800">{event.salesOrder.orderNumber}</span>
                                    </p>
                                    <p>
                                      <span className="text-gray-400">Customer:</span>{' '}
                                      <span className="font-medium text-gray-800">{event.salesOrder.customer?.companyName ?? '—'}</span>
                                    </p>
                                    {event.salesOrder.shipTracking && (
                                      <p>
                                        <span className="text-gray-400">Tracking:</span>{' '}
                                        <span className="font-mono font-medium text-gray-800">{event.salesOrder.shipTracking}</span>
                                      </p>
                                    )}
                                    {event.salesOrder.shipCarrier && (
                                      <p>
                                        <span className="text-gray-400">Carrier:</span>{' '}
                                        <span className="font-medium text-gray-800">{event.salesOrder.shipCarrier}</span>
                                      </p>
                                    )}
                                    {event.salesOrder.shippingCost && (
                                      <p>
                                        <span className="text-gray-400">Shipping Cost:</span>{' '}
                                        <span className="font-medium text-gray-800">${Number(event.salesOrder.shippingCost).toFixed(2)}</span>
                                      </p>
                                    )}
                                  </>
                                ) : event.order ? (
                                  <>
                                    {event.order.olmNumber && (
                                      <p>
                                        <span className="text-gray-400">OLM #:</span>{' '}
                                        <span className="font-semibold font-mono text-gray-800">OLM-{event.order.olmNumber}</span>
                                      </p>
                                    )}
                                    <p>
                                      <span className="text-gray-400">{event.order.orderSource === 'backmarket' ? 'BackMarket #:' : 'Amazon #:'}</span>{' '}
                                      <span className="font-semibold font-mono text-gray-800">{event.order.amazonOrderId}</span>
                                    </p>
                                    {event.order.shipToName && (
                                      <p>
                                        <span className="text-gray-400">Buyer:</span>{' '}
                                        <span className="font-medium text-gray-800">
                                          {event.order.shipToName}
                                          {event.order.shipToCity && event.order.shipToState
                                            ? ` · ${event.order.shipToCity}, ${event.order.shipToState}`
                                            : ''}
                                        </span>
                                      </p>
                                    )}
                                    {event.order.label && (
                                      <>
                                        <p>
                                          <span className="text-gray-400">Tracking:</span>{' '}
                                          <span className="font-mono font-medium text-gray-800">{event.order.label.trackingNumber}</span>
                                        </p>
                                        {(event.order.label.carrier || event.order.label.serviceCode) && (
                                          <p>
                                            <span className="text-gray-400">Carrier:</span>{' '}
                                            <span className="font-medium text-gray-800">
                                              {[event.order.label.carrier, event.order.label.serviceCode].filter(Boolean).join(' · ')}
                                            </span>
                                          </p>
                                        )}
                                        {event.order.label.shipmentCost && (
                                          <p>
                                            <span className="text-gray-400">Shipping Cost:</span>{' '}
                                            <span className="font-medium text-gray-800">${Number(event.order.label.shipmentCost).toFixed(2)}</span>
                                          </p>
                                        )}
                                      </>
                                    )}
                                  </>
                                ) : null}
                                {event.location && (
                                  <p>
                                    <span className="text-gray-400">Shipped from:</span>{' '}
                                    <span className="font-medium text-gray-800">
                                      {event.location.warehouse.name} / {event.location.name}
                                    </span>
                                  </p>
                                )}
                              </>
                            ) : (event.eventType === 'ASSIGNED' || event.eventType === 'UNASSIGNED') && event.order ? (
                              <>
                                {event.order.olmNumber && (
                                  <p>
                                    <span className="text-gray-400">OLM #:</span>{' '}
                                    <span className="font-semibold font-mono text-gray-800">OLM-{event.order.olmNumber}</span>
                                  </p>
                                )}
                                <p>
                                  <span className="text-gray-400">{event.order.orderSource === 'backmarket' ? 'BackMarket #:' : 'Amazon #:'}</span>{' '}
                                  <span className="font-semibold font-mono text-gray-800">{event.order.amazonOrderId}</span>
                                </p>
                                {event.order.shipToName && (
                                  <p>
                                    <span className="text-gray-400">Buyer:</span>{' '}
                                    <span className="font-medium text-gray-800">{event.order.shipToName}</span>
                                  </p>
                                )}
                              </>
                            ) : (
                              <>
                                {event.purchaseOrder && (
                                  <p>
                                    <span className="text-gray-400">PO:</span>{' '}
                                    <span className="font-semibold text-gray-800">PO{event.purchaseOrder.poNumber}</span>
                                    {' · '}{event.purchaseOrder.vendor.name}
                                  </p>
                                )}
                                {event.receipt && (
                                  <p>
                                    <span className="text-gray-400">Received:</span>{' '}
                                    <span className="font-medium text-gray-800">
                                      {new Date(event.receipt.receivedAt).toLocaleString('en-US', {
                                        month: 'short', day: 'numeric', year: 'numeric',
                                        hour: 'numeric', minute: '2-digit',
                                      })}
                                    </span>
                                  </p>
                                )}
                                {event.location && (
                                  <p>
                                    <span className="text-gray-400">Location:</span>{' '}
                                    <span className="font-medium text-gray-800">
                                      {event.location.warehouse.name} / {event.location.name}
                                    </span>
                                  </p>
                                )}
                                {event.notes && !event.purchaseOrder && (
                                  <p className="text-gray-500 italic">{event.notes}</p>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t shrink-0 space-y-2">
          {/* Label preview + print */}
          {result && (
            <div className="flex items-start gap-4">
              {/* Mirrors the printed 2.25×1.25 label: prominent SKU + grade badge, centered serial QR + compact kit chip + optional TRG QR. */}
              <div className="border border-gray-300 rounded-md bg-white px-2.5 py-2 shadow-sm flex flex-col" style={{ width: 240, height: 134 }}>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-bold text-gray-900 leading-none truncate" title={result.product.sku}>{result.product.sku}</p>
                  {result.grade && <span className="shrink-0 inline-flex items-center justify-center rounded bg-gray-900 text-white text-[11px] font-bold leading-none px-1.5 py-1">{result.grade.grade}</span>}
                </div>
                <div className="flex items-center justify-center gap-2.5 flex-1 min-h-0">
                  <div className="flex flex-col items-center shrink-0" style={{ minWidth: 38, maxWidth: 140 }}>
                    {serialQr && <img src={serialQr} alt="Serial QR" style={{ width: 38, height: 38 }} />}
                    <span className="text-[11px] font-mono font-bold text-black leading-tight text-center break-all mt-0.5">{result.serialNumber}</span>
                  </div>
                  {result.product.kitInstruction?.instructions && (
                    <div className="inline-flex items-center justify-center rounded border border-gray-300 bg-gray-50 px-2 py-1 overflow-hidden" style={{ maxWidth: 110, maxHeight: 60 }}>
                      <p className="text-[9px] leading-tight text-gray-900 text-center break-words line-clamp-4">{result.product.kitInstruction.instructions}</p>
                    </div>
                  )}
                  {result.trgId && (
                    <div className="flex flex-col items-center shrink-0" style={{ width: 38 }}>
                      <span className="text-[6px] font-bold text-gray-500 leading-none">TRG</span>
                      {trgQr && <img src={trgQr} alt="TRG ID QR" style={{ width: 34, height: 34 }} className="mt-0.5" />}
                      <span className="text-[7px] font-mono text-gray-700 leading-tight text-center break-all mt-0.5">{result.trgId}</span>
                    </div>
                  )}
                </div>
                <p className="text-[7px] text-gray-400 text-right">
                  {new Date().toLocaleString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true })}
                </p>
              </div>
              <div className="flex flex-col gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={printLabel}
                  className="flex items-center gap-1.5 h-8 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90 transition-colors"
                >
                  <Printer size={13} />
                  Print Label
                </button>
                <span className="text-[9px] text-gray-400 text-center">30334 · 2.25×1.25&quot;</span>
              </div>
            </div>
          )}
          <div className="flex items-center justify-end">
            <button type="button" onClick={onClose}
              className="h-8 px-4 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
