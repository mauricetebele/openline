'use client'
import { useState, useRef, useEffect } from 'react'
import { Search, Download, AlertCircle, X, Pencil, Check, NotebookPen, MapPin, Copy, Archive, Warehouse, LocateFixed, Building2, Tag, FileText, CircleDot, Printer, Star, ArrowRightLeft, Undo2, Zap } from 'lucide-react'
import { jsPDF } from 'jspdf'
import { drawSerialLabel } from '@/lib/print-serial-labels'
import { clsx } from 'clsx'
import GradeBadge from '@/components/GradeBadge'
import SerialFmiChecker from '@/components/SerialFmiChecker'

// ─── Types ────────────────────────────────────────────────────────────────────

interface SerialResult {
  id: string
  serialNumber: string
  status: string
  productId: string
  sku: string
  description: string
  vendorId: string | null
  vendor: string | null
  lastEventType: string | null
  lastEventDate: string | null
  lastMovementType: string | null
  lastMovementDate: string | null
  location: string | null
  locationId: string | null
  warehouseId: string | null
  binLocation: string | null
  poNumber: string | null
  cost: number | null
  grade: string | null
  note: string | null
  unlockCode: string | null
  trgId: string | null
  batteryHealthPct: number | null
  vrma: string | null
  repairOrderId: string | null
  repairOrderNumber: string | null
  /** Out at the repair vendor, not yet received back through its repair order
   *  (movement-locked — see src/lib/repair-lock.ts). */
  atRepairVendor?: boolean
  kitInstructions: string | null
}

interface WarehouseWithLocations {
  id: string
  name: string
  locations: { id: string; name: string; isFinishedGoods?: boolean }[]
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(d: string | null) {
  if (!d) return '—'
  return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function fmtEventType(e: string | null) {
  if (!e) return '—'
  return e.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

const STATUS_COLOR: Record<string, string> = {
  IN_STOCK:     'bg-green-100 text-green-700',
  OUT_OF_STOCK: 'bg-gray-100 text-gray-500',
}

function parseSNs(raw: string) {
  return raw
    .split(/[\n,;]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .filter((s, i, arr) => arr.findIndex(x => x.toLowerCase() === s.toLowerCase()) === i)
}

function exportCSV(found: SerialResult[], notFound: string[], showUnlockCode = false, showBatteryHealth = false, showTrgId = false) {
  const headers = ['Serial #', 'Status', 'SKU', 'Grade', 'Description', 'Vendor', 'Last Event Type', 'Date of Last Event', 'Last Movement', 'Date of Last Movement', 'Current Location', 'Bin', ...(showUnlockCode ? ['Unlock Code'] : []), ...(showTrgId ? ['TRG ID'] : []), ...(showBatteryHealth ? ['Battery Health %'] : []), 'PO #', 'VRMA', 'Repair Order #', 'Cost', 'Note']
  const rows = found.map(r => [
    r.serialNumber,
    r.atRepairVendor ? 'AT REPAIR VENDOR' : r.status.replace('_', ' '),
    r.sku,
    r.grade ?? '',
    r.description,
    r.vendor ?? '',
    fmtEventType(r.lastEventType),
    fmtDate(r.lastEventDate),
    fmtEventType(r.lastMovementType),
    fmtDate(r.lastMovementDate),
    r.location ?? '',
    r.binLocation ?? '',
    ...(showUnlockCode ? [r.unlockCode ?? ''] : []),
    ...(showTrgId ? [r.trgId ?? ''] : []),
    ...(showBatteryHealth ? [r.batteryHealthPct != null ? String(r.batteryHealthPct) : ''] : []),
    r.poNumber ?? '',
    r.vrma ?? '',
    r.repairOrderNumber ?? '',
    r.cost != null ? r.cost.toFixed(2) : '',
    r.note ?? '',
  ])
  notFound.forEach(sn => rows.push([sn, 'NOT FOUND', ...Array(headers.length - 2).fill('')]))

  const csv = [headers, ...rows]
    .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n')

  const blob = new Blob([csv], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `serial-search-${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function SerialSearchManager() {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [found, setFound] = useState<SerialResult[]>([])
  const [notFound, setNotFound] = useState<string[]>([])
  const [searched, setSearched] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Location filter state
  const [warehouses, setWarehouses] = useState<WarehouseWithLocations[]>([])
  const [filterWarehouseId, setFilterWarehouseId] = useState<string>('')
  const [filterLocationId, setFilterLocationId] = useState<string>('')
  const [filterPo, setFilterPo] = useState('')
  const [filterStatus, setFilterStatus] = useState<string>('')
  const [filterVendor, setFilterVendor] = useState<string>('')
  const [filterSku, setFilterSku] = useState('')
  const [filterGrade, setFilterGrade] = useState<string>('')
  const [filterVrma, setFilterVrma] = useState<string>('')
  const [limit, setLimit] = useState<number>(500)
  const [vendors, setVendors] = useState<{ id: string; name: string }[]>([])
  const [grades, setGrades] = useState<{ id: string; grade: string }[]>([])

  const [copied, setCopied] = useState(false)

  // Fetch warehouses and vendors for filters
  useEffect(() => {
    fetch('/api/vendors')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.data) setVendors(d.data) })
      .catch(() => {})
  }, [])
  useEffect(() => {
    fetch('/api/warehouses')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.data) setWarehouses(d.data) })
      .catch(() => {})
  }, [])
  useEffect(() => {
    fetch('/api/grades')
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (d?.data) setGrades(d.data.map((g: { id: string; grade: string }) => ({ id: g.id, grade: g.grade }))) })
      .catch(() => {})
  }, [])

  // Inline note editing state
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingNote, setEditingNote] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const cancelNoteRef = useRef(false)

  // Checkbox selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())

  // Bulk note state
  const [bulkNote, setBulkNote] = useState('')
  const [bulkSaving, setBulkSaving] = useState(false)

  // Bulk bin location state
  const [bulkBin, setBulkBin] = useState('')
  const [bulkBinSaving, setBulkBinSaving] = useState(false)

  // Move inventory state
  const [moveWarehouseId, setMoveWarehouseId] = useState('')
  const [moveLocationId, setMoveLocationId] = useState('')
  const [moveLoading, setMoveLoading] = useState(false)

  // Grade change state
  const [gradeChangeId, setGradeChangeId] = useState<string>('')
  const [gradeChangeLoading, setGradeChangeLoading] = useState(false)

  // 1-Click "Grade As → Move to Ready → Print" state
  const [readyGradeId, setReadyGradeId] = useState<string>('')
  const [readyLocationId, setReadyLocationId] = useState<string>('')
  const [readyBusy, setReadyBusy] = useState(false)
  // Finished-goods ("ready") locations across all warehouses.
  const fgLocations = warehouses.flatMap(w =>
    w.locations.filter(l => l.isFinishedGoods).map(l => ({ id: l.id, name: l.name, warehouseName: w.name })))
  // Default the destination to the only finished-goods location when there's one.
  useEffect(() => {
    if (!readyLocationId && fgLocations.length === 1) setReadyLocationId(fgLocations[0].id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warehouses])

  // Vendor RMA state
  const [rmaLoading, setRmaLoading] = useState(false)
  const [rmaBanner, setRmaBanner] = useState<{ rmaNumber: string } | null>(null)
  // Add/remove serials to/from an EXISTING (modifiable) vendor RMA.
  const [existingVrmas, setExistingVrmas] = useState<{ id: string; rmaNumber: string; vendorId: string; vendorName: string }[]>([])
  const [addToVrmaId, setAddToVrmaId] = useState('')
  const [vrmaAction, setVrmaAction] = useState<'add' | 'remove' | null>(null)
  const [vrmaActionMsg, setVrmaActionMsg] = useState<string | null>(null)

  // Sort state
  const [sortCol, setSortCol] = useState<string | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')

  // Optional "Unlock Code" column — off by default, choice remembered per browser.
  const [showUnlockCode, setShowUnlockCode] = useState(false)
  useEffect(() => {
    try { setShowUnlockCode(localStorage.getItem('serialSearch_showUnlockCode') === '1') } catch { /* ignore */ }
  }, [])
  function toggleUnlockCol() {
    setShowUnlockCode(v => {
      const nv = !v
      try { localStorage.setItem('serialSearch_showUnlockCode', nv ? '1' : '0') } catch { /* ignore */ }
      return nv
    })
  }

  // Optional "TRG ID" column — off by default, choice remembered per browser.
  const [showTrgId, setShowTrgId] = useState(false)
  useEffect(() => {
    try { setShowTrgId(localStorage.getItem('serialSearch_showTrgId') === '1') } catch { /* ignore */ }
  }, [])
  function toggleTrgIdCol() {
    setShowTrgId(v => {
      const nv = !v
      try { localStorage.setItem('serialSearch_showTrgId', nv ? '1' : '0') } catch { /* ignore */ }
      return nv
    })
  }

  // Optional "Battery Health %" column — off by default, choice remembered per browser.
  const [showBatteryHealth, setShowBatteryHealth] = useState(false)
  useEffect(() => {
    try { setShowBatteryHealth(localStorage.getItem('serialSearch_showBatteryHealth') === '1') } catch { /* ignore */ }
  }, [])
  function toggleBatteryCol() {
    setShowBatteryHealth(v => {
      const nv = !v
      try { localStorage.setItem('serialSearch_showBatteryHealth', nv ? '1' : '0') } catch { /* ignore */ }
      return nv
    })
  }

  const count = parseSNs(input).length
  const allSelected = found.length > 0 && found.every(r => selectedIds.has(r.id))
  const someSelected = selectedIds.size > 0

  function toggleRow(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (allSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(found.map(r => r.id)))
    }
  }

  async function handleSearch() {
    const sns = parseSNs(input)
    const hasFilter = filterWarehouseId || filterLocationId || filterPo.trim() || filterStatus || filterVendor || filterSku.trim() || filterGrade || filterVrma
    if (!sns.length && !hasFilter) return
    setLoading(true)
    setErr(null)
    setSearched(false)
    setEditingId(null)
    setSelectedIds(new Set())
    setBulkNote('')
    setBulkBin('')
    try {
      const params = new URLSearchParams()
      if (sns.length) params.set('serials', sns.join(','))
      if (filterLocationId) params.set('locationId', filterLocationId)
      else if (filterWarehouseId) params.set('warehouseId', filterWarehouseId)
      if (filterPo.trim()) params.set('poNumber', filterPo.trim())
      if (filterStatus) params.set('status', filterStatus)
      if (filterVendor) params.set('vendorId', filterVendor)
      if (filterSku.trim()) params.set('sku', filterSku.trim())
      if (filterGrade) params.set('grade', filterGrade)
      if (filterVrma) params.set('vrma', filterVrma)
      params.set('limit', String(limit))
      const res = await fetch(`/api/serial-search?${params}`)
      const data = await res.json()
      if (!res.ok) { setErr(data.error ?? 'Search failed'); return }
      setFound(data.found)
      setNotFound(data.notFound ?? [])
      setSearched(true)
    } catch {
      setErr('Network error — please try again')
    } finally {
      setLoading(false)
    }
  }

  function handleClear() {
    setInput('')
    setFound([])
    setNotFound([])
    setSearched(false)
    setErr(null)
    setEditingId(null)
    setSelectedIds(new Set())
    setBulkNote('')
    setBulkBin('')
    setFilterWarehouseId('')
    setFilterLocationId('')
    setFilterPo('')
    setFilterStatus('')
    setFilterVendor('')
    setFilterSku('')
    setFilterGrade('')
    textareaRef.current?.focus()
  }

  function startEdit(r: SerialResult) {
    setEditingId(r.id)
    setEditingNote(r.note ?? '')
  }

  async function saveNote(id: string) {
    if (cancelNoteRef.current) { cancelNoteRef.current = false; return }
    setSavingId(id)
    try {
      const res = await fetch('/api/serial-search/note', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, note: editingNote }),
      })
      if (res.ok) {
        const saved = editingNote.trim() || null
        setFound(prev => prev.map(r => r.id === id ? { ...r, note: saved } : r))
      }
    } catch { /* ignore */ }
    finally {
      setSavingId(null)
      setEditingId(null)
    }
  }


  async function applyBulkNote() {
    if (selectedIds.size === 0) return
    setBulkSaving(true)
    const note = bulkNote.trim() || null
    const ids = Array.from(selectedIds)
    try {
      await Promise.all(ids.map(id =>
        fetch('/api/serial-search/note', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, note }),
        })
      ))
      setFound(prev => prev.map(r => selectedIds.has(r.id) ? { ...r, note } : r))
      setSelectedIds(new Set())
      setBulkNote('')
    } catch { /* ignore */ }
    finally { setBulkSaving(false) }
  }

  // Count how many selected serials are IN_STOCK
  // Units at the repair vendor are movement-locked, so bulk actions skip them.
  const selectedInStock = found.filter(r => selectedIds.has(r.id) && r.status === 'IN_STOCK' && !r.atRepairVendor)
  const selectedAtRepair = found.filter(r => selectedIds.has(r.id) && r.atRepairVendor).length

  async function applyBulkBin() {
    if (selectedInStock.length === 0) return
    setBulkBinSaving(true)
    try {
      const res = await fetch('/api/serials/bin-location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: selectedInStock.map(r => r.id), binLocation: bulkBin }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to update')
      const newBin = bulkBin.trim() || null
      const updatedIds = new Set(selectedInStock.map(r => r.id))
      setFound(prev => prev.map(r => updatedIds.has(r.id) ? { ...r, binLocation: newBin } : r))
      setSelectedIds(new Set())
      setBulkBin('')
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to update bin location')
    } finally {
      setBulkBinSaving(false)
    }
  }

  async function handleMoveInventory() {
    if (selectedInStock.length === 0 || !moveLocationId) return
    setMoveLoading(true)
    try {
      const res = await fetch('/api/serials/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: selectedInStock.map(r => r.id), locationId: moveLocationId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to move')
      setSelectedIds(new Set())
      setMoveWarehouseId('')
      setMoveLocationId('')
      await handleSearch()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to move inventory')
    } finally {
      setMoveLoading(false)
    }
  }

  // Vendor RMA validation helpers
  const rmaEligible = selectedInStock.filter(r => r.vendorId)
  const rmaVendorIds = new Set(rmaEligible.map(r => r.vendorId))
  const rmaMixedVendors = rmaVendorIds.size > 1
  const rmaNoVendor = selectedInStock.filter(r => !r.vendorId)
  const rmaReady = rmaEligible.length > 0 && !rmaMixedVendors && rmaNoVendor.length === 0

  // Load modifiable (Awaiting Vendor Approval) RMAs for the "add to existing" picker.
  useEffect(() => {
    fetch('/api/vendor-rma?status=AWAITING_VENDOR_APPROVAL')
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        const arr = Array.isArray(d) ? d : (Array.isArray(d?.rmas) ? d.rmas : [])
        setExistingVrmas(arr.map((v: { id: string; rmaNumber: string; vendorId: string; vendor?: { name?: string } }) =>
          ({ id: v.id, rmaNumber: v.rmaNumber, vendorId: v.vendorId, vendorName: v.vendor?.name ?? '' })))
      })
      .catch(() => {})
  }, [rmaBanner, vrmaActionMsg]) // refresh after create/add/remove

  // Eligible RMAs for the current selection: modifiable RMAs whose vendor matches
  // the selected serials' vendor(s). When the selection has a single vendor, we
  // narrow to it; otherwise show all modifiable RMAs.
  const selectedVendorIds = new Set(found.filter(r => selectedIds.has(r.id) && r.vendorId).map(r => r.vendorId as string))
  const eligibleVrmas = selectedVendorIds.size > 0
    ? existingVrmas.filter(v => selectedVendorIds.has(v.vendorId))
    : existingVrmas
  const selectedSerialNumbers = () => found.filter(r => selectedIds.has(r.id)).map(r => r.serialNumber)

  async function handleAddToExistingVrma() {
    const serialNumbers = selectedSerialNumbers()
    if (!addToVrmaId || serialNumbers.length === 0) return
    setVrmaAction('add'); setVrmaActionMsg(null); setErr(null)
    try {
      const res = await fetch(`/api/vendor-rma/${addToVrmaId}/add-serials`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serialNumbers }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to add to Vendor RMA')
      const vrma = existingVrmas.find(v => v.id === addToVrmaId)
      const skipped = new Set<string>((data.skipped ?? []).map((s: { serialNumber: string }) => s.serialNumber))
      const addedSerials = new Set(serialNumbers.filter(sn => !skipped.has(sn)))
      setFound(prev => prev.map(r => addedSerials.has(r.serialNumber) ? { ...r, vrma: vrma?.rmaNumber ?? r.vrma } : r))
      setVrmaActionMsg(`Added ${data.added} to ${vrma?.rmaNumber ?? 'RMA'}${data.skipped?.length ? ` · ${data.skipped.length} skipped` : ''}.`)
      setSelectedIds(new Set())
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : 'Failed to add to Vendor RMA') }
    finally { setVrmaAction(null) }
  }

  async function handleRemoveFromExistingVrma() {
    const serialNumbers = selectedSerialNumbers()
    if (serialNumbers.length === 0) return
    setVrmaAction('remove'); setVrmaActionMsg(null); setErr(null)
    try {
      const res = await fetch('/api/vendor-rma/remove-serials', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serialNumbers }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to remove from Vendor RMA')
      const skipped = new Set<string>((data.skipped ?? []).map((s: { serialNumber: string }) => s.serialNumber))
      const removedSerials = new Set(serialNumbers.filter(sn => !skipped.has(sn)))
      setFound(prev => prev.map(r => removedSerials.has(r.serialNumber) ? { ...r, vrma: null } : r))
      setVrmaActionMsg(`Removed ${data.removed} from their RMA${data.skipped?.length ? ` · ${data.skipped.length} skipped` : ''}.`)
      setSelectedIds(new Set())
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : 'Failed to remove from Vendor RMA') }
    finally { setVrmaAction(null) }
  }

  async function handleCreateVendorRMA() {
    if (!rmaReady) return
    setRmaLoading(true)
    setErr(null)
    try {
      const res = await fetch('/api/vendor-rma/bulk-create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: rmaEligible.map(r => r.id) }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to create Vendor RMA')
      setRmaBanner({ rmaNumber: data.rmaNumber })
      setSelectedIds(new Set())
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to create Vendor RMA')
    } finally {
      setRmaLoading(false)
    }
  }

  async function handleChangeGrade() {
    if (selectedInStock.length === 0 || gradeChangeId === '') return
    setGradeChangeLoading(true)
    setErr(null)
    try {
      const gradeId = gradeChangeId === '__none__' ? null : gradeChangeId
      const res = await fetch('/api/serials/change-grade', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: selectedInStock.map(r => r.id), gradeId }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to change grade')
      setSelectedIds(new Set())
      setGradeChangeId('')
      await handleSearch()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to change grade')
    } finally {
      setGradeChangeLoading(false)
    }
  }

  // ── 1-Click: Grade As → Move to Ready → Print ──────────────────────────────
  // Grade the selected in-stock serials, move them to the chosen finished-goods
  // location, then open the serial-label print prompt for exactly those units.
  async function handleGradeMoveReady() {
    if (readyBusy || selectedInStock.length === 0 || !readyGradeId || !readyLocationId) return
    const units = [...selectedInStock] // snapshot before the refresh clears selection
    const gradeLabel = grades.find(g => g.id === readyGradeId)?.grade ?? null
    setReadyBusy(true)
    setErr(null)
    try {
      const gradeRes = await fetch('/api/serials/change-grade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: units.map(r => r.id), gradeId: readyGradeId }),
      })
      if (!gradeRes.ok) throw new Error((await gradeRes.json().catch(() => ({}))).error ?? 'Failed to change grade')

      const moveRes = await fetch('/api/serials/move', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialIds: units.map(r => r.id), locationId: readyLocationId }),
      })
      if (!moveRes.ok) throw new Error((await moveRes.json().catch(() => ({}))).error ?? 'Failed to move')

      // Print labels with the NEW grade for exactly the units we just processed.
      const W = 2.25 * 72, H = 1.25 * 72
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [H, W] })
      for (let idx = 0; idx < units.length; idx++) {
        if (idx > 0) doc.addPage([H, W], 'landscape')
        const r = units[idx]
        await drawSerialLabel(doc, { serialNumber: r.serialNumber, sku: r.sku, grade: gradeLabel, trgId: r.trgId, kitInstructions: r.kitInstructions })
      }
      const url = URL.createObjectURL(doc.output('blob'))
      const printWindow = window.open(url, '_blank')
      if (printWindow) printWindow.onload = () => printWindow.print()

      setSelectedIds(new Set())
      await handleSearch()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Grade & move to ready failed')
    } finally {
      setReadyBusy(false)
    }
  }

  async function printBulkLabels() {
    const selected = sortedFound.filter(r => selectedIds.has(r.id))
    if (selected.length === 0) return

    const W = 2.25 * 72 // label width in points
    const H = 1.25 * 72 // label height in points
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [H, W] })

    for (let idx = 0; idx < selected.length; idx++) {
      if (idx > 0) doc.addPage([H, W], 'landscape')
      const r = selected[idx]
      // Shared renderer (adds the TRG QR when a TRG ID is present).
      await drawSerialLabel(doc, { serialNumber: r.serialNumber, sku: r.sku, grade: r.grade, trgId: r.trgId, kitInstructions: r.kitInstructions })
    }

    const pdfBlob = doc.output('blob')
    const url = URL.createObjectURL(pdfBlob)
    const printWindow = window.open(url, '_blank')
    if (printWindow) {
      printWindow.onload = () => { printWindow.print() }
    }
  }

  function handleSort(col: string) {
    if (sortCol === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortCol(col)
      setSortDir('asc')
    }
  }

  const sortedFound = sortCol === null ? found : [...found].sort((a, b) => {
    let av: string | number | null = null
    let bv: string | number | null = null
    if (sortCol === 'serialNumber')   { av = a.serialNumber;   bv = b.serialNumber }
    if (sortCol === 'status')         { av = a.status;         bv = b.status }
    if (sortCol === 'sku')            { av = a.sku;            bv = b.sku }
    if (sortCol === 'grade')          { av = a.grade;          bv = b.grade }
    if (sortCol === 'vendor')         { av = a.vendor;         bv = b.vendor }
    if (sortCol === 'lastEventType')    { av = a.lastEventType;    bv = b.lastEventType }
    if (sortCol === 'lastEventDate')   { av = a.lastEventDate;   bv = b.lastEventDate }
    if (sortCol === 'lastMovementType') { av = a.lastMovementType; bv = b.lastMovementType }
    if (sortCol === 'lastMovementDate') { av = a.lastMovementDate; bv = b.lastMovementDate }
    if (sortCol === 'location')        { av = a.location;        bv = b.location }
    if (sortCol === 'binLocation')    { av = a.binLocation;    bv = b.binLocation }
    if (sortCol === 'unlockCode')     { av = a.unlockCode;     bv = b.unlockCode }
    if (sortCol === 'trgId')          { av = a.trgId;          bv = b.trgId }
    if (sortCol === 'batteryHealthPct') { av = a.batteryHealthPct ?? -Infinity; bv = b.batteryHealthPct ?? -Infinity }
    if (sortCol === 'poNumber')       { av = a.poNumber;       bv = b.poNumber }
    if (sortCol === 'cost')           { av = a.cost ?? -Infinity; bv = b.cost ?? -Infinity }
    if (sortCol === 'note')           { av = a.note;           bv = b.note }
    if (sortCol === 'vrma')           { av = a.vrma;           bv = b.vrma }
    if (sortCol === 'repairOrderNumber') { av = a.repairOrderNumber; bv = b.repairOrderNumber }
    // Nulls to bottom
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    const cmp = typeof av === 'number' && typeof bv === 'number'
      ? av - bv
      : String(av).localeCompare(String(bv))
    return sortDir === 'asc' ? cmp : -cmp
  })

  const hasResults = searched && (found.length > 0 || notFound.length > 0)

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-6 py-4 border-b bg-white shrink-0">
        <h1 className="text-xl font-semibold text-gray-900">Serial # Search</h1>
        <p className="text-sm text-gray-500 mt-0.5">Look up multiple serial numbers at once — paste from a spreadsheet or scan one per line</p>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="px-6 py-5 space-y-5">

          {/* Input area */}
          <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-gray-700">
                Serial Numbers
                <span className="text-gray-400 font-normal ml-2">one per line, or comma-separated</span>
              </label>
              {input && (
                <button onClick={handleClear} className="text-xs text-gray-400 hover:text-gray-600 flex items-center gap-1">
                  <X size={12} /> Clear
                </button>
              )}
            </div>
            <textarea
              ref={textareaRef}
              rows={6}
              autoFocus
              className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amazon-blue resize-none"
              placeholder={'SN001\nSN002\nSN003'}
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault()
                  handleSearch()
                }
              }}
            />
            {/* Filters */}
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2.5 mt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-blue-700 flex items-center gap-1.5">
                  <Search size={13} /> Filters
                </span>
                {(filterWarehouseId || filterLocationId || filterPo || filterStatus || filterVendor || filterSku || filterGrade || filterVrma) && (
                  <button
                    onClick={() => { setFilterWarehouseId(''); setFilterLocationId(''); setFilterPo(''); setFilterStatus(''); setFilterVendor(''); setFilterSku(''); setFilterGrade(''); setFilterVrma('') }}
                    className="text-xs text-blue-400 hover:text-blue-600 flex items-center gap-1"
                  >
                    <X size={12} /> Clear all
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Warehouse size={11} /> Warehouse</label>
                  <select className="input w-full text-xs" value={filterWarehouseId} onChange={e => { setFilterWarehouseId(e.target.value); setFilterLocationId('') }}>
                    <option value="">All</option>
                    {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><LocateFixed size={11} /> Location</label>
                  <select className="input w-full text-xs" value={filterLocationId} onChange={e => setFilterLocationId(e.target.value)} disabled={!filterWarehouseId}>
                    <option value="">All</option>
                    {(warehouses.find(w => w.id === filterWarehouseId)?.locations ?? []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Building2 size={11} /> Vendor</label>
                  <select className="input w-full text-xs" value={filterVendor} onChange={e => setFilterVendor(e.target.value)}>
                    <option value="">All</option>
                    {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Tag size={11} /> SKU</label>
                  <input type="text" className="input w-full text-xs" placeholder="e.g. SKU-001" value={filterSku} onChange={e => setFilterSku(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleSearch() }} />
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><FileText size={11} /> PO #</label>
                  <input type="text" className="input w-full text-xs" placeholder="e.g. 1042" value={filterPo} onChange={e => setFilterPo(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') handleSearch() }} />
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><CircleDot size={11} /> Status</label>
                  <select className="input w-full text-xs" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
                    <option value="">All</option>
                    <option value="IN_STOCK">In Stock</option>
                    <option value="OUT_OF_STOCK">Out of Stock</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Star size={11} /> Grade</label>
                  <select className="input w-full text-xs" value={filterGrade} onChange={e => setFilterGrade(e.target.value)}>
                    <option value="">All</option>
                    {grades.map(g => <option key={g.id} value={g.grade}>{g.grade}</option>)}
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Archive size={11} /> On VRMA</label>
                  <select className="input w-full text-xs" value={filterVrma} onChange={e => setFilterVrma(e.target.value)}>
                    <option value="">All</option>
                    <option value="not_on_vrma">Not on a Vendor RMA</option>
                    <option value="on_vrma">Exists on a Vendor RMA</option>
                  </select>
                </div>
                <div>
                  <label className="text-[10px] font-semibold text-blue-500 uppercase tracking-wide mb-1 flex items-center gap-1"><Search size={11} /> Max Results</label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    step={100}
                    className="input w-full text-xs"
                    value={limit}
                    onChange={e => setLimit(Math.max(1, Math.min(10000, parseInt(e.target.value, 10) || 500)))}
                    onKeyDown={e => { if (e.key === 'Enter') handleSearch() }}
                    title="Max rows returned per search (applies to filter and partial-serial searches; up to 10,000)"
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-400">
                {count > 0
                  ? `${count} serial${count !== 1 ? 's' : ''} detected`
                  : (filterWarehouseId || filterPo || filterStatus || filterVendor || filterSku || filterGrade || filterVrma)
                    ? 'Filters set — hit Search'
                    : 'Paste serial numbers above or use filters'}
                {count > 0 && <span className="ml-2 text-gray-300">·</span>}
                {count > 0 && <span className="ml-2">⌘+Enter to search</span>}
              </span>
              <div className="flex gap-2">
                <button
                  onClick={handleSearch}
                  disabled={(count === 0 && !filterWarehouseId && !filterPo.trim() && !filterStatus && !filterVendor && !filterSku.trim() && !filterGrade && !filterVrma) || loading}
                  className="flex items-center gap-2 bg-amazon-blue text-white text-sm font-medium px-4 py-1.5 rounded-lg hover:opacity-90 disabled:opacity-50"
                >
                  <Search size={14} />
                  {loading ? 'Searching…' : `Search${count > 0 ? ` (${count})` : ''}`}
                </button>
              </div>
            </div>
          </div>

          {/* Error */}
          {err && (
            <div className="flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 text-sm">
              <AlertCircle size={15} className="mt-0.5 shrink-0" />
              <span className="flex-1">{err}</span>
              <button onClick={() => setErr(null)} className="text-red-400 hover:text-red-600">✕</button>
            </div>
          )}

          {/* Summary row */}
          {searched && (
            <div className="flex items-center justify-between text-sm">
              <div className="flex items-center gap-4">
                <span className="text-gray-600">
                  <span className="font-semibold text-gray-900">{found.length}</span> found
                </span>
                {notFound.length > 0 && (
                  <span className="text-red-600">
                    <span className="font-semibold">{notFound.length}</span> not found
                  </span>
                )}
              </div>
              {hasResults && (
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none" title="Show the Unlock Code column">
                    <input
                      type="checkbox"
                      checked={showUnlockCode}
                      onChange={toggleUnlockCol}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Unlock Code
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none" title="Show the TRG ID column">
                    <input
                      type="checkbox"
                      checked={showTrgId}
                      onChange={toggleTrgIdCol}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    TRG ID
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none" title="Show the Battery Health % column">
                    <input
                      type="checkbox"
                      checked={showBatteryHealth}
                      onChange={toggleBatteryCol}
                      className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    Battery Health
                  </label>
                  <button
                    onClick={() => exportCSV(sortedFound, notFound, showUnlockCode, showBatteryHealth, showTrgId)}
                    className="flex items-center gap-1.5 text-sm text-gray-600 border border-gray-300 px-3 py-1.5 rounded-lg hover:bg-gray-50"
                  >
                    <Download size={13} /> Export CSV
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Not-found chips */}
          {notFound.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-4">
              <p className="text-xs font-semibold text-red-700 uppercase tracking-wide mb-2">Not Found in Inventory</p>
              <div className="flex flex-wrap gap-1.5">
                {notFound.map(sn => (
                  <span key={sn} className="inline-block font-mono text-xs bg-white border border-red-200 text-red-700 rounded px-2 py-0.5">
                    {sn}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Bulk actions bar — shown when rows are selected */}
          {someSelected && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-indigo-700">
                  {selectedIds.size} selected
                  {selectedInStock.length > 0 && selectedInStock.length < selectedIds.size && (
                    <span className="font-normal text-indigo-500 ml-1">({selectedInStock.length} in stock)</span>
                  )}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={printBulkLabels}
                    className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700"
                  >
                    <Printer size={12} />
                    Print Label{selectedIds.size !== 1 ? 's' : ''} ({selectedIds.size})
                  </button>
                  <button
                    onClick={() => setSelectedIds(new Set())}
                    className="text-indigo-400 hover:text-indigo-600"
                    title="Clear selection"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
              {/* 1-Click: Grade As → Move to Ready → Print */}
              <div className="bg-emerald-50 border border-emerald-300 rounded-xl px-4 py-3">
                <div className="flex items-center gap-2 mb-2">
                  <Zap size={16} className="text-emerald-500 shrink-0" />
                  <p className="text-[10px] font-semibold text-emerald-600 uppercase tracking-wide">1-Click · Grade &amp; Move to Ready</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-emerald-700 font-medium">Grade as</span>
                  <select value={readyGradeId} onChange={e => setReadyGradeId(e.target.value)} disabled={selectedInStock.length === 0}
                    className="text-xs border border-emerald-300 rounded-lg px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-400 disabled:bg-gray-100 disabled:text-gray-400">
                    <option value="">Grade…</option>
                    {grades.map(g => <option key={g.id} value={g.id}>{g.grade}</option>)}
                  </select>
                  <span className="text-xs text-emerald-700 font-medium">move to</span>
                  <select value={readyLocationId} onChange={e => setReadyLocationId(e.target.value)} disabled={selectedInStock.length === 0 || fgLocations.length === 0}
                    className="text-xs border border-emerald-300 rounded-lg px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-400 disabled:bg-gray-100 disabled:text-gray-400">
                    <option value="">{fgLocations.length ? 'Finished-goods location…' : 'No finished-goods location set'}</option>
                    {fgLocations.map(l => <option key={l.id} value={l.id}>{l.warehouseName} — {l.name}</option>)}
                  </select>
                  <button onClick={handleGradeMoveReady}
                    disabled={readyBusy || selectedInStock.length === 0 || !readyGradeId || !readyLocationId}
                    className="flex items-center gap-1.5 text-xs font-semibold bg-emerald-600 text-white px-3 py-1.5 rounded-lg hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap">
                    <Zap size={12} />
                    {readyBusy ? 'Processing…' : `Grade, Move & Print (${selectedInStock.length})`}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {/* Bulk note */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <NotebookPen size={18} className="text-indigo-400 shrink-0" />
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Apply Note</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={bulkNote}
                      onChange={e => setBulkNote(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') applyBulkNote() }}
                      placeholder="Note for all selected…"
                      className="flex-1 text-xs border border-indigo-300 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white"
                    />
                    <button
                      onClick={applyBulkNote}
                      disabled={bulkSaving}
                      className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Check size={12} />
                      {bulkSaving ? 'Saving…' : 'Apply'}
                    </button>
                  </div>
                </div>
                {/* Bulk bin location */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <Archive size={18} className="text-indigo-400 shrink-0" />
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Set Bin Location</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={bulkBin}
                      onChange={e => setBulkBin(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') applyBulkBin() }}
                      placeholder={selectedInStock.length > 0 ? 'Bin (e.g. A1)…' : 'No IN_STOCK selected'}
                      disabled={selectedInStock.length === 0}
                      className="flex-1 text-xs border border-indigo-300 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white disabled:bg-gray-100 disabled:text-gray-400"
                    />
                    <button
                      onClick={applyBulkBin}
                      disabled={bulkBinSaving || selectedInStock.length === 0}
                      className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <MapPin size={12} />
                      {bulkBinSaving ? 'Saving…' : 'Set'}
                    </button>
                  </div>
                </div>
                {/* Move inventory */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <ArrowRightLeft size={18} className="text-indigo-400 shrink-0" />
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Move Inventory</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={moveWarehouseId}
                      onChange={e => { setMoveWarehouseId(e.target.value); setMoveLocationId('') }}
                      disabled={selectedInStock.length === 0}
                      className="flex-1 text-xs border border-indigo-300 rounded-lg px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white disabled:bg-gray-100 disabled:text-gray-400"
                    >
                      <option value="">Warehouse…</option>
                      {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
                    </select>
                    <select
                      value={moveLocationId}
                      onChange={e => setMoveLocationId(e.target.value)}
                      disabled={selectedInStock.length === 0 || !moveWarehouseId}
                      className="flex-1 text-xs border border-indigo-300 rounded-lg px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white disabled:bg-gray-100 disabled:text-gray-400"
                    >
                      <option value="">Location…</option>
                      {(warehouses.find(w => w.id === moveWarehouseId)?.locations ?? []).map(l => (
                        <option key={l.id} value={l.id}>{l.name}</option>
                      ))}
                    </select>
                    <button
                      onClick={handleMoveInventory}
                      disabled={moveLoading || selectedInStock.length === 0 || !moveLocationId}
                      className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      <ArrowRightLeft size={12} />
                      {moveLoading ? 'Moving…' : 'Move'}
                    </button>
                  </div>
                </div>
                {/* Change Grade */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-[11px] font-black italic text-indigo-400 leading-none tracking-tight shrink-0">ABC</span>
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Change Grade</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={gradeChangeId}
                      onChange={e => setGradeChangeId(e.target.value)}
                      disabled={selectedInStock.length === 0}
                      className="flex-1 text-xs border border-indigo-300 rounded-lg px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-400 bg-white disabled:bg-gray-100 disabled:text-gray-400"
                    >
                      <option value="">Select grade…</option>
                      <option value="__none__">No Grade</option>
                      {grades.map(g => <option key={g.id} value={g.id}>{g.grade}</option>)}
                    </select>
                    <button
                      onClick={handleChangeGrade}
                      disabled={gradeChangeLoading || selectedInStock.length === 0 || gradeChangeId === ''}
                      className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                    >
                      {gradeChangeLoading ? 'Changing…' : 'Change'}
                    </button>
                  </div>
                </div>
                {/* Create Vendor RMA */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <Undo2 size={18} className="text-indigo-400 shrink-0" />
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Create Vendor RMA</p>
                  </div>
                  <div className="space-y-2">
                    {selectedInStock.length === 0 && (
                      <p className="text-[11px] text-gray-400">No IN_STOCK serials selected</p>
                    )}
                    {rmaNoVendor.length > 0 && (
                      <p className="text-[11px] text-red-500">{rmaNoVendor.length} serial(s) have no vendor</p>
                    )}
                    {rmaMixedVendors && (
                      <p className="text-[11px] text-red-500">Mixed vendors — select from one vendor only</p>
                    )}
                    {selectedInStock.length > 0 && selectedIds.size - selectedInStock.length - selectedAtRepair > 0 && (
                      <p className="text-[11px] text-amber-600">{selectedIds.size - selectedInStock.length - selectedAtRepair} non-IN_STOCK excluded</p>
                    )}
                    {selectedAtRepair > 0 && (
                      <p className="text-[11px] text-blue-600">{selectedAtRepair} at repair vendor excluded (receive back through the repair order first)</p>
                    )}
                    {rmaReady && (
                      <p className="text-[11px] text-indigo-600">{rmaEligible.length} serial(s) from {rmaEligible[0].vendor}</p>
                    )}
                    <button
                      onClick={handleCreateVendorRMA}
                      disabled={!rmaReady || rmaLoading}
                      className="flex items-center gap-1.5 text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap w-full justify-center"
                    >
                      <Undo2 size={12} />
                      {rmaLoading ? 'Creating…' : 'Create RMA'}
                    </button>
                  </div>
                </div>
                {/* Add / remove to an EXISTING vendor RMA */}
                <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="flex items-center gap-2 mb-2">
                    <Undo2 size={18} className="text-indigo-400 shrink-0" />
                    <p className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">Existing Vendor RMA</p>
                  </div>
                  <div className="space-y-2">
                    <select
                      value={addToVrmaId}
                      onChange={e => setAddToVrmaId(e.target.value)}
                      className="w-full text-xs border border-indigo-300 rounded-lg px-2 py-1.5 bg-white focus:outline-none focus:ring-1 focus:ring-indigo-400"
                    >
                      <option value="">{eligibleVrmas.length ? 'Choose RMA (Awaiting Approval)…' : 'No eligible RMAs'}</option>
                      {eligibleVrmas.map(v => <option key={v.id} value={v.id}>{v.rmaNumber}{v.vendorName ? ` · ${v.vendorName}` : ''}</option>)}
                    </select>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={handleAddToExistingVrma}
                        disabled={!addToVrmaId || vrmaAction !== null || selectedIds.size === 0}
                        className="flex-1 flex items-center justify-center gap-1 text-xs font-medium bg-indigo-600 text-white px-2 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {vrmaAction === 'add' ? 'Adding…' : 'Add'}
                      </button>
                      <button
                        onClick={handleRemoveFromExistingVrma}
                        disabled={vrmaAction !== null || selectedIds.size === 0}
                        title="Remove selected serials from their RMA (only if not scanned out and RMA is awaiting approval)"
                        className="flex-1 flex items-center justify-center gap-1 text-xs font-medium bg-white border border-red-300 text-red-600 px-2 py-1.5 rounded-lg hover:bg-red-50 disabled:opacity-50"
                      >
                        {vrmaAction === 'remove' ? 'Removing…' : 'Remove'}
                      </button>
                    </div>
                    {vrmaActionMsg && <p className="text-[11px] text-indigo-600">{vrmaActionMsg}</p>}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* RMA success banner */}
          {rmaBanner && (
            <div className="flex items-center gap-3 bg-green-50 border border-green-200 text-green-700 rounded-lg px-4 py-3 text-sm">
              <Check size={16} className="shrink-0" />
              <span className="flex-1">
                Vendor RMA <span className="font-semibold">{rmaBanner.rmaNumber}</span> created successfully.{' '}
                <a href="/vendor-rma" className="underline hover:text-green-900">View RMAs</a>
              </span>
              <button onClick={() => setRmaBanner(null)} className="text-green-400 hover:text-green-600">
                <X size={14} />
              </button>
            </div>
          )}

          {/* Floating note editor */}
          {editingId && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/20" onClick={() => { cancelNoteRef.current = true; setEditingId(null) }}>
              <div
                className="bg-white rounded-xl shadow-xl border border-gray-200 p-4 w-96 space-y-3"
                onClick={e => e.stopPropagation()}
              >
                <div className="flex items-center gap-2">
                  <NotebookPen size={16} className="text-indigo-500" />
                  <p className="text-sm font-semibold text-gray-800">Edit Note</p>
                  <span className="text-[10px] text-gray-400 font-mono ml-auto">
                    {found.find(r => r.id === editingId)?.serialNumber}
                  </span>
                </div>
                <input
                  autoFocus
                  type="text"
                  value={editingNote}
                  onChange={e => setEditingNote(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveNote(editingId) }
                    if (e.key === 'Escape') { cancelNoteRef.current = true; setEditingId(null) }
                  }}
                  className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-400 focus:border-indigo-400"
                  placeholder="Add a note…"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => { cancelNoteRef.current = true; setEditingId(null) }}
                    className="text-xs text-gray-500 hover:text-gray-700 px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => saveNote(editingId)}
                    disabled={savingId === editingId}
                    className="text-xs font-medium bg-indigo-600 text-white px-3 py-1.5 rounded-lg hover:bg-indigo-700 disabled:opacity-50 flex items-center gap-1.5"
                  >
                    <Check size={12} />
                    {savingId === editingId ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Results table */}
          {found.length > 0 && (
            <div className="rounded-xl overflow-hidden shadow-sm border border-gray-200/80">
              <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="bg-gradient-to-r from-gray-800 to-gray-900">
                    {/* Select-all checkbox */}
                    <th className="pl-3 pr-1 py-3 w-8">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleAll}
                        className="rounded border-gray-500 bg-gray-700 text-indigo-400 focus:ring-indigo-500"
                      />
                    </th>
                    {/* Serial # header with copy button */}
                    <th
                      className="px-3 py-3 text-[11px] font-semibold text-gray-300 uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:text-white transition-colors"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1" onClick={() => handleSort('serialNumber')}>
                          Serial #
                          <span className={clsx('text-[10px]', sortCol === 'serialNumber' ? 'text-indigo-400' : 'text-gray-500')}>
                            {sortCol === 'serialNumber' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </span>
                        </span>
                        <button
                          title="Copy all serials"
                          onClick={(e) => {
                            e.stopPropagation()
                            const text = sortedFound.map(r => r.serialNumber).join('\n')
                            navigator.clipboard.writeText(text)
                            setCopied(true)
                            setTimeout(() => setCopied(false), 1500)
                          }}
                          className={clsx(
                            'p-0.5 rounded transition-colors',
                            copied ? 'text-green-400' : 'text-gray-500 hover:text-indigo-400',
                          )}
                        >
                          {copied ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                      </span>
                    </th>
                    {([
                      ['sku',           'SKU'],
                      ['grade',         'Grade'],
                      ['vendor',        'Vendor'],
                      ['lastEventType',    'Last Event'],
                      ['lastEventDate',   'Event Date'],
                      ['lastMovementType', 'Last Movement'],
                      ['lastMovementDate', 'Movement Date'],
                      ['location',         'Location'],
                      ['binLocation',   'Bin'],
                      ...(showUnlockCode ? [['unlockCode', 'Unlock Code'] as [string, string]] : []),
                      ...(showTrgId ? [['trgId', 'TRG ID'] as [string, string]] : []),
                      ...(showBatteryHealth ? [['batteryHealthPct', 'Battery %'] as [string, string]] : []),
                      ['poNumber',      'PO #'],
                      ['vrma',          'VRMA'],
                      ['repairOrderNumber', 'Repair Order #'],
                      ['cost',          'Cost'],
                      ['note',          'Note'],
                    ] as [string, string][]).map(([col, label]) => (
                      <th
                        key={col}
                        onClick={() => handleSort(col)}
                        className="px-3 py-3 text-[11px] font-semibold text-gray-300 uppercase tracking-wider whitespace-nowrap cursor-pointer select-none hover:text-white transition-colors"
                      >
                        <span className="inline-flex items-center gap-1">
                          {label}
                          <span className={clsx('text-[10px]', sortCol === col ? 'text-indigo-400' : 'text-gray-500')}>
                            {sortCol === col ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
                          </span>
                        </span>
                      </th>
                    ))}
                    <th className="px-3 py-3 text-[11px] font-semibold text-gray-300 uppercase tracking-wider whitespace-nowrap">FMI</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedFound.map((r, i) => (
                    <tr
                      key={r.serialNumber}
                      className={clsx(
                        'border-b border-gray-100 last:border-0 transition-all duration-150',
                        selectedIds.has(r.id)
                          ? 'bg-indigo-50 hover:bg-indigo-100/80'
                          : i % 2 === 0
                            ? 'bg-white hover:bg-blue-50/60'
                            : 'bg-gray-50/50 hover:bg-blue-50/60',
                      )}
                    >
                      {/* Row checkbox */}
                      <td className="pl-3 pr-1 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(r.id)}
                          onChange={() => toggleRow(r.id)}
                          className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-gray-900">{r.serialNumber}</span>
                          {r.atRepairVendor ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded-full font-medium whitespace-nowrap bg-blue-100 text-blue-700"
                              title={`On ${r.repairOrderNumber ?? 'a repair order'} — can't be moved until received back in through the repair order`}>
                              At Repair Vendor
                            </span>
                          ) : (
                            <span className={clsx('text-[10px] px-1.5 py-0.5 rounded-full font-medium whitespace-nowrap', STATUS_COLOR[r.status] ?? 'bg-gray-100 text-gray-600')}>
                              {r.status.replace('_', ' ')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="font-mono text-xs text-gray-700">{r.sku}</span>
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">{r.grade ? <GradeBadge grade={r.grade} size="xs" /> : <span className="text-gray-300 text-xs">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">{r.vendor ?? <span className="text-gray-300">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">{fmtEventType(r.lastEventType)}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-400 whitespace-nowrap">{fmtDate(r.lastEventDate)}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">{fmtEventType(r.lastMovementType)}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-400 whitespace-nowrap">{fmtDate(r.lastMovementDate)}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">{r.location ?? <span className="text-gray-300">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs font-mono text-gray-500 whitespace-nowrap">{r.binLocation ?? <span className="text-gray-300">—</span>}</td>
                      {showUnlockCode && (
                        <td className="px-3 py-2.5 text-xs font-mono text-gray-700 whitespace-nowrap">{r.unlockCode ?? <span className="text-gray-300">—</span>}</td>
                      )}
                      {showTrgId && (
                        <td className="px-3 py-2.5 text-xs font-mono text-gray-700 whitespace-nowrap">{r.trgId ?? <span className="text-gray-300">—</span>}</td>
                      )}
                      {showBatteryHealth && (
                        <td className="px-3 py-2.5 text-xs font-mono text-gray-700 whitespace-nowrap">{r.batteryHealthPct != null ? `${r.batteryHealthPct}%` : <span className="text-gray-300">—</span>}</td>
                      )}
                      <td className="px-3 py-2.5 text-xs font-mono text-gray-600 whitespace-nowrap">{r.poNumber ?? <span className="text-gray-300">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs font-mono text-gray-600 whitespace-nowrap">{r.vrma ? <span className="font-semibold text-orange-600">{r.vrma}</span> : <span className="text-gray-300">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs font-mono whitespace-nowrap">{r.repairOrderNumber ? <span className="font-semibold text-amazon-blue">{r.repairOrderNumber}</span> : <span className="text-gray-300">—</span>}</td>
                      <td className="px-3 py-2.5 text-xs text-gray-600 whitespace-nowrap">
                        {r.cost != null ? `$${r.cost.toFixed(2)}` : <span className="text-gray-300">—</span>}
                      </td>
                      {/* Note cell */}
                      <td className="px-3 py-2.5 max-w-[180px]">
                        <button
                          onClick={() => startEdit(r)}
                          className="group flex items-center gap-1.5 text-left w-full"
                        >
                          {r.note ? (
                            <>
                              <span className="text-xs text-gray-600 leading-tight truncate">{r.note}</span>
                              <Pencil size={10} className="shrink-0 text-gray-300 group-hover:text-indigo-500 transition-colors" />
                            </>
                          ) : (
                            <span className="text-[11px] text-gray-300 group-hover:text-indigo-500 transition-colors flex items-center gap-1">
                              <Pencil size={10} /> Add note
                            </span>
                          )}
                        </button>
                      </td>
                      {/* FMI / SICKW checker */}
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <SerialFmiChecker serial={r.serialNumber} deviceHint={`${r.sku} ${r.description}`} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* Empty state */}
          {searched && found.length === 0 && notFound.length === 0 && (
            <div className="text-center py-12 text-gray-400 text-sm">No results</div>
          )}

        </div>
      </div>
    </div>
  )
}
