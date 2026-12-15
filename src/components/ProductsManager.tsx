'use client'
import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { Plus, Search, Pencil, Trash2, X, AlertCircle, Package, Upload, Download, CheckCircle2, RotateCcw, Archive, FileText } from 'lucide-react'
import { clsx } from 'clsx'

// ─── Types ────────────────────────────────────────────────────────────────────

interface PackagePresetOption {
  id: string
  name: string
}
interface KitInstructionOption {
  id: string
  name: string
}

interface Product {
  id: string
  description: string
  sku: string
  isSerializable: boolean
  createdAt: string
  archivedAt: string | null
  defaultPackagePresetId: string | null
  defaultPackagePreset: PackagePresetOption | null
  kitInstructionId: string | null
  kitInstruction: KitInstructionOption | null
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function apiPost(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

async function apiPut(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'PUT',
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

async function apiPatch(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? 'Request failed')
  return data
}

// ─── Error Banner ─────────────────────────────────────────────────────────────

function ErrorBanner({ msg, onClose }: { msg: string; onClose: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700 mb-4">
      <AlertCircle size={14} className="shrink-0" />
      <span className="flex-1">{msg}</span>
      <button type="button" onClick={onClose} className="shrink-0 hover:text-red-900">
        <X size={14} />
      </button>
    </div>
  )
}

// ─── Import Modal ─────────────────────────────────────────────────────────────

interface ImportResult {
  created: number
  skipped: number
  existing: number
  existingSkus: string[]
  errors: { row: number; sku: string; reason: string }[]
}

function ImportModal({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const inputRef  = useRef<HTMLInputElement>(null)
  const [file,       setFile]       = useState<File | null>(null)
  const [dragging,   setDragging]   = useState(false)
  const [uploading,  setUploading]  = useState(false)
  const [result,     setResult]     = useState<ImportResult | null>(null)
  const [err,        setErr]        = useState('')

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragging(false)
    const dropped = e.dataTransfer.files[0]
    if (dropped) pickFile(dropped)
  }

  function pickFile(f: File) {
    setFile(f)
    setResult(null)
    setErr('')
  }

  async function handleUpload() {
    if (!file) return
    setUploading(true)
    setErr('')
    setResult(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res  = await fetch('/api/products/import', { method: 'POST', body: fd })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Import failed')
      setResult(data as ImportResult)
      if (data.created > 0) onImported()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Import failed')
    } finally {
      setUploading(false)
    }
  }

  function downloadTemplate() {
    const csv = 'description,sku,serializable\n' +
      'iPhone 14 Pro 128GB Black,IP14P-128-BLK,yes\n' +
      'Samsung Galaxy S23 256GB,SGS23-256-GRY,no\n'
    const blob = new Blob([csv], { type: 'text/csv' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href = url; a.download = 'products-template.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg mx-4 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
          <div className="flex items-center gap-2">
            <Upload size={16} className="text-amazon-blue" />
            <h2 className="text-sm font-semibold text-gray-900">Import Products from Spreadsheet</h2>
          </div>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4">
          {/* Template download */}
          <div className="flex items-center justify-between rounded-lg bg-blue-50 border border-blue-200 px-4 py-3">
            <div>
              <p className="text-xs font-semibold text-blue-800">Required columns</p>
              <p className="text-xs text-blue-600 mt-0.5">
                <span className="font-mono">description</span>,{' '}
                <span className="font-mono">sku</span>,{' '}
                <span className="font-mono">serializable</span>{' '}
                (yes / no)
              </p>
            </div>
            <button
              type="button"
              onClick={downloadTemplate}
              className="flex items-center gap-1.5 h-8 px-3 rounded-md border border-blue-300 text-blue-700 text-xs font-medium hover:bg-blue-100 shrink-0"
            >
              <Download size={12} />
              Template
            </button>
          </div>

          {/* Drop zone */}
          {!result && (
            <div
              onDragOver={e => { e.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              onClick={() => inputRef.current?.click()}
              className={clsx(
                'rounded-lg border-2 border-dashed cursor-pointer transition-colors px-6 py-10 text-center',
                dragging
                  ? 'border-amazon-blue bg-blue-50'
                  : file
                  ? 'border-green-400 bg-green-50'
                  : 'border-gray-300 hover:border-gray-400 bg-gray-50',
              )}
            >
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) pickFile(f) }}
              />
              {file ? (
                <div className="flex flex-col items-center gap-2">
                  <CheckCircle2 size={28} className="text-green-500" />
                  <p className="text-sm font-medium text-gray-800">{file.name}</p>
                  <p className="text-xs text-gray-400">{(file.size / 1024).toFixed(1)} KB · click to change</p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-2 text-gray-400">
                  <Upload size={28} />
                  <p className="text-sm font-medium text-gray-600">Drop a file here or click to browse</p>
                  <p className="text-xs">CSV, XLSX, or XLS · existing SKUs will be skipped</p>
                </div>
              )}
            </div>
          )}

          {/* Error */}
          {err && <ErrorBanner msg={err} onClose={() => setErr('')} />}

          {/* Result */}
          {result && (
            <div className="space-y-3">
              <div className="rounded-lg border border-gray-200 divide-y">
                <div className="flex items-center gap-3 px-4 py-3">
                  <CheckCircle2 size={16} className="text-green-500 shrink-0" />
                  <span className="text-sm font-medium text-gray-800">
                    {result.created} new SKU{result.created !== 1 ? 's' : ''} added
                  </span>
                </div>
                {result.existing > 0 && (
                  <div className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <AlertCircle size={16} className="text-blue-500 shrink-0" />
                      <span className="text-sm text-gray-700">
                        {result.existing} SKU{result.existing !== 1 ? 's' : ''} already existed and {result.existing !== 1 ? 'were' : 'was'} skipped
                      </span>
                    </div>
                    {result.existingSkus.length > 0 && (
                      <div className="mt-1.5 ml-7 text-xs text-gray-500 max-h-24 overflow-y-auto">
                        {result.existingSkus.join(', ')}
                      </div>
                    )}
                  </div>
                )}
                {result.skipped > 0 && (
                  <div className="flex items-center gap-3 px-4 py-3">
                    <AlertCircle size={16} className="text-amber-500 shrink-0" />
                    <span className="text-sm text-gray-700">
                      {result.skipped} row{result.skipped !== 1 ? 's' : ''} skipped due to errors
                    </span>
                  </div>
                )}
              </div>

              {result.errors.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1.5">Row errors</p>
                  <div className="rounded-lg border border-red-200 bg-red-50 divide-y divide-red-100 max-h-48 overflow-y-auto">
                    {result.errors.map((e, i) => (
                      <div key={i} className="flex items-start gap-2 px-3 py-2 text-xs">
                        <span className="font-mono text-gray-400 shrink-0 w-12">Row {e.row}</span>
                        <span className="font-mono text-gray-600 shrink-0 w-32 truncate" title={e.sku}>{e.sku}</span>
                        <span className="text-red-600">{e.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Allow uploading another file */}
              <button
                type="button"
                onClick={() => { setResult(null); setFile(null) }}
                className="text-xs text-amazon-blue hover:underline"
              >
                Upload another file
              </button>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-2 justify-end px-5 py-4 border-t shrink-0">
          <button type="button" onClick={onClose}
            className="h-9 px-4 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50">
            {result ? 'Close' : 'Cancel'}
          </button>
          {!result && (
            <button
              type="button"
              onClick={handleUpload}
              disabled={!file || uploading}
              className="flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90 disabled:opacity-50"
            >
              {uploading
                ? <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full" />Importing…</>
                : <><Upload size={14} />Import</>
              }
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── Product Form Panel ───────────────────────────────────────────────────────

interface FormState {
  description: string
  sku: string
  isSerializable: boolean | null  // null = not yet chosen
  defaultPackagePresetId: string
  kitInstructionId: string
}

function ProductPanel({
  editing,
  onSaved,
  onClose,
}: {
  editing: Product | null
  onSaved: () => void
  onClose: () => void
}) {
  const isEdit = editing !== null
  const descRef = useRef<HTMLInputElement>(null)

  const [form, setForm] = useState<FormState>({
    description: editing?.description ?? '',
    sku: editing?.sku ?? '',
    isSerializable: editing != null ? editing.isSerializable : null,
    defaultPackagePresetId: editing?.defaultPackagePresetId ?? '',
    kitInstructionId: editing?.kitInstructionId ?? '',
  })
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const [pkgPresets, setPkgPresets] = useState<PackagePresetOption[]>([])
  const [kitPresets, setKitPresets] = useState<KitInstructionOption[]>([])

  useEffect(() => {
    descRef.current?.focus()
    fetch('/api/package-presets')
      .then(r => r.ok ? r.json() : [])
      .then((data: PackagePresetOption[]) => { if (Array.isArray(data)) setPkgPresets(data) })
      .catch(() => {})
    fetch('/api/kit-instructions')
      .then(r => r.ok ? r.json() : [])
      .then((data: KitInstructionOption[]) => { if (Array.isArray(data)) setKitPresets(data) })
      .catch(() => {})
  }, [])

  function set(field: keyof FormState, value: string | boolean | null) {
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  async function handleSave() {
    setErr('')
    if (!form.description.trim()) { setErr('Description is required'); return }
    if (!form.sku.trim()) { setErr('SKU is required'); return }
    if (form.isSerializable === null) { setErr('Please select Serializable or Non-Serializable'); return }

    setSaving(true)
    try {
      if (isEdit) {
        await apiPut(`/api/products/${editing.id}`, form)
      } else {
        await apiPost('/api/products', form)
      }
      onSaved()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex">
      <div className="flex-1 bg-black/30" onClick={onClose} />
      <div className="w-[480px] bg-white shadow-xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b shrink-0">
          <h2 className="text-sm font-semibold text-gray-900">
            {isEdit ? 'Edit Product' : 'New Product'}
          </h2>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {err && <ErrorBanner msg={err} onClose={() => setErr('')} />}

          {/* Description */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Product Description <span className="text-red-500">*</span>
            </label>
            <input
              ref={descRef}
              type="text"
              value={form.description}
              onChange={(e) => set('description', e.target.value)}
              autoComplete="off"
              placeholder="e.g. iPhone 14 Pro 128GB"
              className="w-full h-9 rounded-md border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue"
            />
          </div>

          {/* SKU */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              SKU <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              value={form.sku}
              onChange={(e) => set('sku', e.target.value.toUpperCase())}
              autoComplete="off"
              placeholder="e.g. IP14P-128-BLK"
              className="w-full h-9 rounded-md border border-gray-300 px-3 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-amazon-blue"
            />
            <p className="mt-1 text-[11px] text-gray-400">Must be unique across all products.</p>
          </div>

          {/* Serializable */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-2">
              Serialization <span className="text-red-500">*</span>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => set('isSerializable', false)}
                className={clsx(
                  'flex flex-col items-center gap-2 rounded-lg border-2 px-4 py-4 text-sm font-medium transition-colors',
                  form.isSerializable === false
                    ? 'border-amazon-blue bg-amazon-blue/5 text-amazon-blue'
                    : 'border-gray-200 text-gray-500 hover:border-gray-300 hover:bg-gray-50',
                )}
              >
                <span className="text-xl">📦</span>
                <span>Non-Serializable</span>
                <span className="text-[10px] font-normal text-center leading-tight opacity-70">
                  Tracked by qty only
                </span>
              </button>

              <button
                type="button"
                onClick={() => set('isSerializable', true)}
                className={clsx(
                  'flex flex-col items-center gap-2 rounded-lg border-2 px-4 py-4 text-sm font-medium transition-colors',
                  form.isSerializable === true
                    ? 'border-amazon-blue bg-amazon-blue/5 text-amazon-blue'
                    : 'border-gray-200 text-gray-500 hover:border-gray-300 hover:bg-gray-50',
                )}
              >
                <span className="text-xl">🔢</span>
                <span>Serializable</span>
                <span className="text-[10px] font-normal text-center leading-tight opacity-70">
                  Each unit has a serial #
                </span>
              </button>
            </div>
          </div>

          {/* Default Package Preset */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Default Package Preset
            </label>
            <select
              value={form.defaultPackagePresetId}
              onChange={(e) => set('defaultPackagePresetId', e.target.value)}
              className="w-full h-9 rounded-md border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue bg-white"
            >
              <option value="">— None —</option>
              {pkgPresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-gray-400">Auto-applied when using &quot;Apply Default Presets&quot; on fulfillment page.</p>
          </div>

          {/* Kit Instructions */}
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Kit Instructions</label>
            <select
              value={form.kitInstructionId}
              onChange={(e) => set('kitInstructionId', e.target.value)}
              className="w-full h-9 rounded-md border border-gray-300 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue bg-white"
            >
              <option value="">— None —</option>
              {kitPresets.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
            </select>
            <p className="mt-1 text-[11px] text-gray-400">Printed on the serial label. Manage presets from the Products list.</p>
          </div>

        </div>

        {/* Footer */}
        <div className="flex gap-2 justify-end px-5 py-4 border-t shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-md border border-gray-300 text-sm text-gray-700 hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="h-9 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90 disabled:opacity-60"
          >
            {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Product'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

/** Clickable, sortable column header. */
function SortHeader<T extends string>({ label, col, sortCol, sortDir, onSort, className }: {
  label: string
  col: T
  sortCol: T
  sortDir: 'asc' | 'desc'
  onSort: (col: T) => void
  className?: string
}) {
  const active = sortCol === col
  return (
    <th className={clsx('px-2 py-1.5 text-left text-[10px] font-semibold text-gray-500 uppercase tracking-wide', className)}>
      <button type="button" onClick={() => onSort(col)} className="inline-flex items-center gap-1 hover:text-gray-800 uppercase">
        {label}
        <span className={clsx('text-[9px]', active ? 'text-gray-700' : 'text-gray-300')}>{active ? (sortDir === 'asc' ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  )
}

export default function ProductsManager() {
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [search, setSearch] = useState('')
  const [panel, setPanel] = useState<'create' | Product | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [showImport, setShowImport] = useState(false)
  const [viewArchived, setViewArchived] = useState(false)
  const [actionId, setActionId] = useState<string | null>(null) // restoring/purging
  const [purgeConfirm, setPurgeConfirm] = useState<string | null>(null)
  // Bulk selection + preset assignment
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [sortCol, setSortCol] = useState<'sku' | 'description' | 'isSerializable' | 'pkgPreset' | 'kit' | 'createdAt' | 'archivedAt'>('sku')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [bulkPresetId, setBulkPresetId] = useState('')
  const [bulkPresets, setBulkPresets] = useState<PackagePresetOption[]>([])
  const [bulkApplying, setBulkApplying] = useState(false)
  // Kit instructions: bulk assign + preset management
  const [bulkKitId, setBulkKitId] = useState('')
  const [kitPresets, setKitPresets] = useState<KitInstructionOption[]>([])
  const [bulkKitApplying, setBulkKitApplying] = useState(false)
  const [showKitManager, setShowKitManager] = useState(false)

  const loadKitPresets = () => {
    fetch('/api/kit-instructions')
      .then(r => r.ok ? r.json() : [])
      .then((data: KitInstructionOption[]) => { if (Array.isArray(data)) setKitPresets(data) })
      .catch(() => {})
  }

  useEffect(() => {
    fetch('/api/package-presets')
      .then(r => r.ok ? r.json() : [])
      .then((data: PackagePresetOption[]) => { if (Array.isArray(data)) setBulkPresets(data) })
      .catch(() => {})
    loadKitPresets()
  }, [])

  async function applyBulkKit() {
    if (selectedIds.size === 0) return
    setBulkKitApplying(true)
    try {
      await apiPost('/api/products/bulk-set-kit-instruction', {
        productIds: Array.from(selectedIds), kitInstructionId: bulkKitId || null,
      })
      await load()
      setSelectedIds(new Set())
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to assign kit instructions') }
    finally { setBulkKitApplying(false) }
  }

  // Clear selection when switching views or reloading
  useEffect(() => { setSelectedIds(new Set()) }, [viewArchived, search])

  function toggleSelect(id: string) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function toggleSelectAll() {
    if (selectedIds.size === products.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(products.map(p => p.id)))
    }
  }

  async function handleBulkSetPreset() {
    if (selectedIds.size === 0) return
    setBulkApplying(true)
    setErr('')
    try {
      const res = await fetch('/api/products/bulk-set-preset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productIds: Array.from(selectedIds), packagePresetId: bulkPresetId || null }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed')
      setSelectedIds(new Set())
      load()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Bulk update failed')
    } finally {
      setBulkApplying(false)
    }
  }

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const params = new URLSearchParams()
      if (search.trim()) params.set('search', search.trim())
      if (viewArchived) params.set('archived', 'true')
      const qs = params.toString()
      const url = `/api/products${qs ? `?${qs}` : ''}`
      const res = await fetch(url)
      if (!res.ok) throw new Error('Failed to load')
      const data = await res.json()
      setProducts(data.data)
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [search, viewArchived])

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0)
    return () => clearTimeout(t)
  }, [load, search])

  // Client-side column sorting (products load as a full list).
  function toggleSort(col: typeof sortCol) {
    if (sortCol === col) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    else { setSortCol(col); setSortDir('asc') }
  }

  const sortedProducts = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    const val = (p: Product): string | number => {
      switch (sortCol) {
        case 'description':    return p.description ?? ''
        case 'isSerializable': return p.isSerializable ? 1 : 0
        case 'pkgPreset':      return p.defaultPackagePreset?.name ?? ''
        case 'kit':            return p.kitInstruction?.name ?? ''
        case 'createdAt':      return p.createdAt ?? ''
        case 'archivedAt':     return p.archivedAt ?? ''
        default:               return p.sku ?? ''
      }
    }
    return [...products].sort((a, b) => {
      const av = val(a), bv = val(b)
      if (typeof av === 'string' && typeof bv === 'string') {
        return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * dir
      }
      return (av < bv ? -1 : av > bv ? 1 : 0) * dir
    })
  }, [products, sortCol, sortDir])

  async function handleDelete(id: string) {
    setDeletingId(id)
    try {
      await apiDelete(`/api/products/${id}`)
      setDeleteConfirm(null)
      load()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setDeletingId(null)
    }
  }

  async function handleRestore(id: string) {
    setActionId(id)
    try {
      await apiPatch(`/api/products/${id}`, { action: 'restore' })
      load()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Restore failed')
    } finally {
      setActionId(null)
    }
  }

  async function handlePurge(id: string) {
    setActionId(id)
    try {
      await apiPatch(`/api/products/${id}`, { action: 'purge' })
      setPurgeConfirm(null)
      load()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Purge failed')
    } finally {
      setActionId(null)
    }
  }

  return (
    <div className="flex-1 overflow-auto px-6 py-4">
      {/* Toolbar */}
      <div className="flex items-center gap-3 mb-4">
        <div className="relative">
          <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoComplete="off"
            placeholder="Search products or SKUs…"
            className="h-9 w-64 rounded-md border border-gray-300 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-amazon-blue"
          />
        </div>

        {/* Active / Archived toggle */}
        <div className="flex items-center gap-1 bg-gray-100 rounded-md p-0.5">
          <button
            type="button"
            onClick={() => setViewArchived(false)}
            className={clsx(
              'px-3 py-1.5 text-xs font-medium rounded transition-colors',
              !viewArchived
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700',
            )}
          >
            Active
          </button>
          <button
            type="button"
            onClick={() => setViewArchived(true)}
            className={clsx(
              'flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded transition-colors',
              viewArchived
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700',
            )}
          >
            <Archive size={12} />
            Archived
          </button>
        </div>

        <div className="flex-1" />

        {!viewArchived && (
          <>
            <button
              type="button"
              onClick={() => setShowKitManager(true)}
              className="flex items-center gap-1.5 h-9 px-4 rounded-md border border-gray-300 text-sm text-gray-700 font-medium hover:bg-gray-50"
            >
              <FileText size={14} />
              Kit Instructions
            </button>
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className="flex items-center gap-1.5 h-9 px-4 rounded-md border border-gray-300 text-sm text-gray-700 font-medium hover:bg-gray-50"
            >
              <Upload size={14} />
              Import
            </button>

            <button
              type="button"
              onClick={() => setPanel('create')}
              className="flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue text-white text-sm font-medium hover:bg-amazon-blue/90"
            >
              <Plus size={14} />
              New Product
            </button>
          </>
        )}
      </div>

      {err && <ErrorBanner msg={err} onClose={() => setErr('')} />}

      {/* Bulk preset bar */}
      {!viewArchived && selectedIds.size > 0 && (
        <div className="flex items-center gap-3 mb-3 px-3 py-2 rounded-lg bg-teal-50 border border-teal-200">
          <span className="text-xs font-medium text-teal-800">
            {selectedIds.size} product{selectedIds.size !== 1 ? 's' : ''} selected
          </span>
          <select
            value={bulkPresetId}
            onChange={e => setBulkPresetId(e.target.value)}
            className="h-7 rounded border border-teal-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
          >
            <option value="">— Remove Preset —</option>
            {bulkPresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button
            type="button"
            onClick={handleBulkSetPreset}
            disabled={bulkApplying}
            className="flex items-center gap-1 h-7 px-3 rounded text-xs font-medium bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-60"
          >
            {bulkApplying ? 'Applying…' : bulkPresetId ? 'Set Preset' : 'Clear Preset'}
          </button>
          <span className="w-px h-5 bg-teal-200" />
          <select
            value={bulkKitId}
            onChange={e => setBulkKitId(e.target.value)}
            className="h-7 rounded border border-teal-300 px-2 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
          >
            <option value="">— Remove Kit —</option>
            {kitPresets.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
          <button
            type="button"
            onClick={applyBulkKit}
            disabled={bulkKitApplying}
            className="flex items-center gap-1 h-7 px-3 rounded text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {bulkKitApplying ? 'Applying…' : bulkKitId ? 'Set Kit' : 'Clear Kit'}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="text-xs text-teal-600 hover:underline ml-auto"
          >
            Clear selection
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-20 text-center text-sm text-gray-400">Loading…</div>
      ) : products.length === 0 ? (
        <div className="py-20 text-center">
          <Package size={36} className="mx-auto text-gray-200 mb-3" />
          <p className="text-sm font-medium text-gray-400">
            {search
              ? 'No products match your search'
              : viewArchived
              ? 'No archived products'
              : 'No products yet'}
          </p>
          {!search && !viewArchived && (
            <button
              type="button"
              onClick={() => setPanel('create')}
              className="mt-3 text-sm text-amazon-blue hover:underline"
            >
              Create your first product
            </button>
          )}
        </div>
      ) : viewArchived ? (
        /* ─── Archived Products Table ─── */
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <SortHeader label="SKU" col="sku" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Description" col="description" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Serialization" col="isSerializable" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Archived On" col="archivedAt" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <th className="px-2 py-1.5 w-32" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {sortedProducts.map((product) => (
                <tr key={product.id} className="hover:bg-gray-50 group">
                  <td className="px-2 py-1 font-mono text-xs font-semibold text-gray-600 whitespace-nowrap">{product.sku}</td>
                  <td className="px-2 py-1 text-gray-600">{product.description}</td>
                  <td className="px-2 py-1">
                    {product.isSerializable ? (
                      <span className="inline-flex items-center rounded-full bg-purple-100 text-purple-700 px-2 py-0.5 text-[10px] font-medium">
                        Serializable
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-gray-100 text-gray-600 px-2 py-0.5 text-[10px] font-medium">
                        Non-Serializable
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-gray-400 text-[10px] whitespace-nowrap">
                    {product.archivedAt ? new Date(product.archivedAt).toLocaleDateString() : '—'}
                  </td>
                  <td className="px-2 py-1">
                    {purgeConfirm === product.id ? (
                      <div className="flex items-center gap-2 justify-end">
                        <span className="text-xs text-red-600 whitespace-nowrap">Permanently delete?</span>
                        <button
                          type="button"
                          onClick={() => handlePurge(product.id)}
                          disabled={actionId === product.id}
                          className="text-xs font-medium text-red-600 hover:underline disabled:opacity-60"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setPurgeConfirm(null)}
                          className="text-xs text-gray-500 hover:underline"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => handleRestore(product.id)}
                          disabled={actionId === product.id}
                          className="flex items-center gap-1 h-7 px-2.5 rounded text-xs font-medium text-green-700 hover:bg-green-50 border border-green-300 disabled:opacity-60"
                        >
                          <RotateCcw size={12} />
                          Restore
                        </button>
                        <button
                          type="button"
                          onClick={() => setPurgeConfirm(product.id)}
                          className="p-1.5 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"
                          title="Permanently delete"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        /* ─── Active Products Table ─── */
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-200">
                <th className="px-2 py-1.5 w-8">
                  <input type="checkbox" checked={products.length > 0 && selectedIds.size === products.length} onChange={toggleSelectAll}
                    className="h-3.5 w-3.5 rounded border-gray-300 text-teal-600 focus:ring-teal-500" />
                </th>
                <SortHeader label="SKU" col="sku" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Description" col="description" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Serialization" col="isSerializable" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Pkg Preset" col="pkgPreset" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Kit" col="kit" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <SortHeader label="Created" col="createdAt" sortCol={sortCol} sortDir={sortDir} onSort={toggleSort} />
                <th className="px-2 py-1.5 w-16" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {sortedProducts.map((product) => (
                <tr key={product.id} className={clsx('hover:bg-gray-50 group', selectedIds.has(product.id) && 'bg-teal-50/50')}>
                  <td className="px-2 py-1">
                    <input type="checkbox" checked={selectedIds.has(product.id)} onChange={() => toggleSelect(product.id)}
                      className="h-3.5 w-3.5 rounded border-gray-300 text-teal-600 focus:ring-teal-500" />
                  </td>
                  <td className="px-2 py-1 font-mono text-xs font-semibold text-gray-900 whitespace-nowrap">{product.sku}</td>
                  <td className="px-2 py-1 text-gray-700">{product.description}</td>
                  <td className="px-2 py-1">
                    {product.isSerializable ? (
                      <span className="inline-flex items-center rounded-full bg-purple-100 text-purple-700 px-2 py-0.5 text-[10px] font-medium">
                        Serializable
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-gray-100 text-gray-600 px-2 py-0.5 text-[10px] font-medium">
                        Non-Serializable
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1">
                    {product.defaultPackagePreset ? (
                      <span className="inline-flex items-center rounded-full bg-teal-100 text-teal-700 px-2 py-0.5 text-[10px] font-medium">
                        {product.defaultPackagePreset.name}
                      </span>
                    ) : (
                      <span className="text-[10px] text-gray-300">—</span>
                    )}
                  </td>
                  <td className="px-2 py-1">
                    {product.kitInstruction ? (
                      <span className="inline-flex items-center rounded-full bg-indigo-100 text-indigo-700 px-2 py-0.5 text-[10px] font-medium">
                        {product.kitInstruction.name}
                      </span>
                    ) : (
                      <span className="text-[10px] text-gray-300">—</span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-gray-400 text-[10px] whitespace-nowrap">
                    {new Date(product.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-2 py-1">
                    {deleteConfirm === product.id ? (
                      <div className="flex items-center gap-2 justify-end">
                        <span className="text-[10px] text-red-600 whitespace-nowrap">Delete?</span>
                        <button
                          type="button"
                          onClick={() => handleDelete(product.id)}
                          disabled={deletingId === product.id}
                          className="text-[10px] font-medium text-red-600 hover:underline disabled:opacity-60"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(null)}
                          className="text-[10px] text-gray-500 hover:underline"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          onClick={() => setPanel(product)}
                          className="p-1 rounded text-gray-400 hover:text-amazon-blue hover:bg-blue-50"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteConfirm(product.id)}
                          className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {panel !== null && (
        <ProductPanel
          editing={panel === 'create' ? null : panel}
          onSaved={() => { setPanel(null); load() }}
          onClose={() => setPanel(null)}
        />
      )}

      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImported={load}
        />
      )}
      {showKitManager && (
        <KitInstructionsManagerModal
          onClose={() => { setShowKitManager(false); loadKitPresets(); load() }}
        />
      )}
    </div>
  )
}

// ─── Kit Instructions manager ─────────────────────────────────────────────────

interface KitInstructionRow { id: string; name: string; instructions: string; productCount: number }

function KitInstructionsManagerModal({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<KitInstructionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [newName, setNewName] = useState('')
  const [newInstr, setNewInstr] = useState('')
  const [saving, setSaving] = useState(false)
  const [editId, setEditId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editInstr, setEditInstr] = useState('')

  const load = () => {
    setLoading(true)
    fetch('/api/kit-instructions')
      .then(r => r.ok ? r.json() : [])
      .then((d: KitInstructionRow[]) => setRows(Array.isArray(d) ? d : []))
      .catch(() => {})
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  async function create() {
    if (!newName.trim() || !newInstr.trim()) { setErr('Name and instructions are required'); return }
    setSaving(true); setErr('')
    try {
      const res = await fetch('/api/kit-instructions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName.trim(), instructions: newInstr.trim() }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Failed to create')
      setNewName(''); setNewInstr(''); load()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to create') }
    finally { setSaving(false) }
  }

  async function saveEdit(id: string) {
    setErr('')
    try {
      const res = await fetch(`/api/kit-instructions/${id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: editName.trim(), instructions: editInstr.trim() }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.error ?? 'Failed to save')
      setEditId(null); load()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to save') }
  }

  async function remove(row: KitInstructionRow) {
    if (!confirm(`Delete kit instruction "${row.name}"?${row.productCount > 0 ? ` ${row.productCount} product(s) will lose it.` : ''}`)) return
    setErr('')
    try {
      const res = await fetch(`/api/kit-instructions/${row.id}`, { method: 'DELETE' })
      if (!res.ok) { const d = await res.json(); throw new Error(d.error ?? 'Failed to delete') }
      load()
    } catch (e) { setErr(e instanceof Error ? e.message : 'Failed to delete') }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3 border-b shrink-0">
          <h2 className="text-sm font-semibold text-gray-900 flex items-center gap-2"><FileText size={15} className="text-indigo-600" /> Kit Instructions</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={16} /></button>
        </div>

        <div className="px-5 py-4 overflow-y-auto space-y-4">
          {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded px-3 py-2">{err}</div>}

          {/* Create new */}
          <div className="rounded-lg border border-gray-200 p-3 space-y-2">
            <p className="text-[11px] font-semibold text-gray-500 uppercase tracking-wide">New Kit Instruction</p>
            <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Name (e.g. iPhone 12 Kit)"
              className="w-full h-8 rounded border border-gray-300 px-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400" />
            <textarea value={newInstr} onChange={e => setNewInstr(e.target.value)} placeholder="Instructions value printed on the label…" rows={2}
              className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-400 resize-none" />
            <button onClick={create} disabled={saving}
              className="h-8 px-3 rounded bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50">
              {saving ? 'Adding…' : 'Add'}
            </button>
          </div>

          {/* Existing */}
          {loading ? (
            <div className="text-sm text-gray-400 py-6 text-center">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="text-sm text-gray-400 py-6 text-center">No kit instructions yet.</div>
          ) : (
            <div className="space-y-2">
              {rows.map(row => (
                <div key={row.id} className="rounded-lg border border-gray-200 p-3">
                  {editId === row.id ? (
                    <div className="space-y-2">
                      <input value={editName} onChange={e => setEditName(e.target.value)}
                        className="w-full h-8 rounded border border-gray-300 px-2 text-sm" />
                      <textarea value={editInstr} onChange={e => setEditInstr(e.target.value)} rows={2}
                        className="w-full rounded border border-gray-300 px-2 py-1.5 text-sm resize-none" />
                      <div className="flex gap-2">
                        <button onClick={() => saveEdit(row.id)} className="h-7 px-3 rounded bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">Save</button>
                        <button onClick={() => setEditId(null)} className="h-7 px-3 rounded border border-gray-300 text-xs">Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-gray-900">{row.name}</span>
                          <span className="text-[10px] text-gray-400">{row.productCount} product{row.productCount !== 1 ? 's' : ''}</span>
                        </div>
                        <p className="text-xs text-gray-600 mt-0.5 whitespace-pre-wrap break-words">{row.instructions}</p>
                      </div>
                      <button onClick={() => { setEditId(row.id); setEditName(row.name); setEditInstr(row.instructions) }} className="text-gray-400 hover:text-indigo-600"><Pencil size={13} /></button>
                      <button onClick={() => remove(row)} className="text-gray-400 hover:text-red-500"><Trash2 size={13} /></button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
