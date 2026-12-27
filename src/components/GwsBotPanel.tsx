'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, CheckCircle2, ExternalLink, Loader2, Pause, Pencil, Play, Plus, RefreshCw, Trash2, X,
} from 'lucide-react'
import { clsx } from 'clsx'
import {
  GWS_CONDITION_PRESETS, deriveGwsIds, type GwsConditionCap, type GwsRunLogStatus,
} from '@/lib/gws-bot'

// ─── Types ────────────────────────────────────────────────────────────────────

interface Product {
  id: string
  title: string
  sku: string | null
  baseId: string | null
  url: string | null
  maxQty: number | null
  enabled: boolean
  notes: string | null
  conditionCaps: GwsConditionCap[]
}

interface RunLog {
  id: string
  productId: string | null
  productTitle: string
  sku: string | null
  url: string | null
  condition: string | null
  unitPrice: number | null
  qty: number | null
  status: string
  note: string | null
  createdAt: string
}

interface BotState {
  enabled: boolean
  updatedAt: string | null
  updatedBy: string | null
  products: Product[]
  logs: RunLog[]
}

type Banner = { kind: 'success' | 'error'; message: string }

/** Caps as edited in the UI (price kept as the raw input string). */
type CapDraft = { condition: string; maxPrice: string }

// ─── Styling helpers ──────────────────────────────────────────────────────────

const INPUT =
  'w-full h-9 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40'
const LABEL = 'block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1'
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50'
const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50'
const CARD = 'rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'

const STATUS_STYLES: Record<GwsRunLogStatus, { label: string; className: string }> = {
  added_to_cart: { label: 'Added to cart', className: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300' },
  reserved: { label: 'Reserved', className: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  skipped_price_cap: { label: 'Over price cap', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  skipped_condition: { label: 'Condition not watched', className: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300' },
  skipped_disabled: { label: 'Disabled', className: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300' },
  sold_out: { label: 'Sold out', className: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300' },
  error: { label: 'Error', className: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300' },
}

const fmtMoney = (n: number | null | undefined) =>
  typeof n === 'number' && Number.isFinite(n)
    ? n.toLocaleString(undefined, { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
    : '—'

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init?.headers } : init?.headers,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`)
  return data as T
}

function capsToDrafts(caps: GwsConditionCap[]): CapDraft[] {
  return caps.map(c => ({ condition: c.condition, maxPrice: String(c.maxPrice) }))
}

/** Validates drafts → caps; returns an error string on bad input. */
function draftsToCaps(drafts: CapDraft[]): GwsConditionCap[] | string {
  const out: GwsConditionCap[] = []
  const seen = new Set<string>()
  for (const d of drafts) {
    const condition = d.condition.trim()
    if (!condition) return 'Every price cap needs a condition name'
    const price = Number(d.maxPrice)
    if (d.maxPrice.trim() === '' || !Number.isFinite(price) || price < 0) return `Enter a valid max price for "${condition}"`
    const key = condition.toLowerCase()
    if (seen.has(key)) return `Duplicate condition "${condition}"`
    seen.add(key)
    out.push({ condition, maxPrice: price })
  }
  return out
}

// ─── Small building blocks ────────────────────────────────────────────────────

function Switch({ checked, onChange, disabled, label }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-50',
        checked ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600',
      )}
    >
      <span
        className={clsx(
          'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-4' : 'translate-x-0.5',
        )}
      />
    </button>
  )
}

function CapPill({ cap }: { cap: GwsConditionCap }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-900/30 border border-indigo-200 dark:border-indigo-800 px-2.5 py-0.5 text-xs text-indigo-800 dark:text-indigo-200">
      <span>{cap.condition}</span>
      <span className="font-semibold">≤ {fmtMoney(cap.maxPrice)}</span>
    </span>
  )
}

function CapsEditor({ caps, onChange }: { caps: CapDraft[]; onChange: (c: CapDraft[]) => void }) {
  const [custom, setCustom] = useState('')
  const used = new Set(caps.map(c => c.condition.trim().toLowerCase()))

  const add = (condition: string) => {
    const name = condition.trim()
    if (!name || used.has(name.toLowerCase())) return
    onChange([...caps, { condition: name, maxPrice: '' }])
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {GWS_CONDITION_PRESETS.map(p => (
          <button
            key={p}
            type="button"
            disabled={used.has(p.toLowerCase())}
            onClick={() => add(p)}
            className="inline-flex items-center gap-1 rounded-full border border-dashed border-gray-300 dark:border-gray-600 px-2.5 py-0.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Plus size={12} /> {p}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          className={clsx(INPUT, 'max-w-xs')}
          placeholder="Custom condition (e.g. Used - Fair)"
          value={custom}
          onChange={e => setCustom(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') { e.preventDefault(); add(custom); setCustom('') }
          }}
        />
        <button type="button" className={BTN_SECONDARY} onClick={() => { add(custom); setCustom('') }} disabled={!custom.trim()}>
          <Plus size={14} /> Add
        </button>
      </div>
      {caps.length === 0 ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">
          No conditions yet — Nori will skip every condition until you add a price cap.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {caps.map((c, i) => (
            <li key={i} className="flex items-center gap-2">
              <input
                className={clsx(INPUT, 'flex-1')}
                value={c.condition}
                aria-label="Condition"
                onChange={e => onChange(caps.map((x, j) => (j === i ? { ...x, condition: e.target.value } : x)))}
              />
              <div className="relative w-36">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
                <input
                  className={clsx(INPUT, 'pl-6')}
                  type="number"
                  min={0}
                  step="0.01"
                  inputMode="decimal"
                  placeholder="Max unit price"
                  aria-label={`Max unit price for ${c.condition}`}
                  value={c.maxPrice}
                  onChange={e => onChange(caps.map((x, j) => (j === i ? { ...x, maxPrice: e.target.value } : x)))}
                />
              </div>
              <button
                type="button"
                aria-label={`Remove ${c.condition}`}
                onClick={() => onChange(caps.filter((_, j) => j !== i))}
                className="p-1.5 rounded text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
              >
                <X size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ─── Product form (add + full edit) ──────────────────────────────────────────

interface ProductPayload {
  title: string
  url: string | null
  sku: string | null
  maxQty: number | null
  enabled: boolean
  notes: string | null
  conditionCaps: GwsConditionCap[]
}

function ProductForm({ initial, submitLabel, onSubmit, onCancel }: {
  initial?: Product
  submitLabel: string
  onSubmit: (p: ProductPayload) => Promise<void>
  onCancel: () => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [url, setUrl] = useState(initial?.url ?? '')
  // Only pre-fill the override when the stored SKU differs from what the URL yields.
  const [sku, setSku] = useState(() => {
    if (!initial?.sku) return ''
    return deriveGwsIds({ url: initial.url }).sku === initial.sku ? '' : initial.sku
  })
  const [maxQty, setMaxQty] = useState(initial?.maxQty != null ? String(initial.maxQty) : '')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [caps, setCaps] = useState<CapDraft[]>(capsToDrafts(initial?.conditionCaps ?? []))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const preview = useMemo(() => deriveGwsIds({ sku, url }), [sku, url])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!title.trim()) return setError('Product title is required')
    const qtyText = maxQty.trim()
    const qty = qtyText === '' ? null : Number(qtyText)
    if (qty !== null && (!Number.isInteger(qty) || qty <= 0)) return setError('Max Qty must be a positive whole number (or blank for Buy all)')
    const parsedCaps = draftsToCaps(caps)
    if (typeof parsedCaps === 'string') return setError(parsedCaps)

    setSaving(true)
    try {
      await onSubmit({
        title: title.trim(),
        url: url.trim() || null,
        sku: sku.trim() || null,
        maxQty: qty,
        enabled,
        notes: notes.trim() || null,
        conditionCaps: parsedCaps,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} className={clsx(CARD, 'p-4 space-y-4')}>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className={LABEL}>Product title / match name *</label>
          <input className={INPUT} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. iPhone 15 Pro 128GB" autoFocus />
        </div>
        <div>
          <label className={LABEL}>GoWholesale URL</label>
          <input className={INPUT} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://gowholesale.com/p/…/GWS194346195169R" />
        </div>
        <div>
          <label className={LABEL}>SKU override (optional)</label>
          <input className={INPUT} value={sku} onChange={e => setSku(e.target.value)} placeholder="GWS194346195169R" />
        </div>
        <div>
          <label className={LABEL}>Max Qty (blank = Buy all)</label>
          <input className={INPUT} type="number" min={1} step={1} value={maxQty} onChange={e => setMaxQty(e.target.value)} placeholder="Buy all" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-gray-500 dark:text-gray-400">Detected:</span>
        <span data-no-translate className={clsx('rounded px-2 py-0.5 font-mono', preview.sku ? 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200' : 'text-gray-400')}>
          SKU {preview.sku ?? '—'}
        </span>
        <span data-no-translate className={clsx('rounded px-2 py-0.5 font-mono', preview.baseId ? 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200' : 'text-gray-400')}>
          Base ID {preview.baseId ?? '—'}
        </span>
        {!preview.sku && !preview.baseId && (
          <span className="text-gray-400">No GWS ID — matching will fall back to the title.</span>
        )}
      </div>

      <div>
        <label className={LABEL}>Notes</label>
        <textarea
          className={clsx(INPUT, 'h-auto min-h-[60px] py-2')}
          value={notes}
          onChange={e => setNotes(e.target.value)}
          placeholder="Optional notes for Nori / the team"
        />
      </div>

      <div>
        <label className={LABEL}>Per-condition price caps (max unit price)</label>
        <CapsEditor caps={caps} onChange={setCaps} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
          <Switch checked={enabled} onChange={setEnabled} label="Enabled" /> Enabled
        </label>
        <div className="flex gap-2">
          <button type="button" className={BTN_SECONDARY} onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="submit" className={BTN_PRIMARY} disabled={saving}>
            {saving && <Loader2 size={14} className="animate-spin" />} {submitLabel}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </form>
  )
}

// ─── Product card ─────────────────────────────────────────────────────────────

function ProductCard({ product, onPatch, onDelete }: {
  product: Product
  onPatch: (id: string, patch: Partial<ProductPayload>) => Promise<void>
  onDelete: (p: Product) => Promise<void>
}) {
  const [mode, setMode] = useState<'view' | 'caps' | 'edit'>('view')
  const [capDrafts, setCapDrafts] = useState<CapDraft[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try { await fn() } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed')
    } finally { setBusy(false) }
  }

  if (mode === 'edit') {
    return (
      <ProductForm
        initial={product}
        submitLabel="Save changes"
        onCancel={() => setMode('view')}
        onSubmit={async p => { await onPatch(product.id, p); setMode('view') }}
      />
    )
  }

  return (
    <div className={clsx(CARD, 'p-4', !product.enabled && 'opacity-70')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 data-no-translate className="text-sm font-semibold text-gray-900 dark:text-gray-100">{product.title}</h3>
            {product.sku && (
              <span data-no-translate className="rounded bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 font-mono text-[11px] text-gray-700 dark:text-gray-300">
                {product.sku}
              </span>
            )}
            {product.baseId && (
              <span data-no-translate className="rounded bg-sky-50 dark:bg-sky-900/30 px-1.5 py-0.5 font-mono text-[11px] text-sky-800 dark:text-sky-300" title="Base ID — covers every condition suffix">
                Base {product.baseId}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
            <span>Max qty: <span className="font-medium text-gray-700 dark:text-gray-200">{product.maxQty ?? 'Buy all'}</span></span>
            {product.url && (
              <a href={product.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-amazon-blue hover:underline">
                GoWholesale <ExternalLink size={11} />
              </a>
            )}
          </div>
          {product.notes && (
            <p data-no-translate className="text-xs text-gray-600 dark:text-gray-300 whitespace-pre-wrap">{product.notes}</p>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Switch
            checked={product.enabled}
            disabled={busy}
            label={product.enabled ? 'Disable product' : 'Enable product'}
            onChange={v => run(() => onPatch(product.id, { enabled: v }))}
          />
          <button type="button" aria-label="Edit product" title="Edit" onClick={() => setMode('edit')}
            className="ml-2 p-1.5 rounded text-gray-500 hover:text-gray-900 hover:bg-gray-100 dark:hover:text-gray-100 dark:hover:bg-gray-800">
            <Pencil size={14} />
          </button>
          <button type="button" aria-label="Delete product" title="Delete" disabled={busy}
            onClick={() => run(() => onDelete(product))}
            className="p-1.5 rounded text-gray-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30">
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      <div className="mt-3">
        {mode === 'caps' ? (
          <div className="space-y-2">
            <CapsEditor caps={capDrafts} onChange={setCapDrafts} />
            <div className="flex gap-2">
              <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setMode('view')}>Cancel</button>
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={busy}
                onClick={() => {
                  const caps = draftsToCaps(capDrafts)
                  if (typeof caps === 'string') { setError(caps); return }
                  void run(async () => { await onPatch(product.id, { conditionCaps: caps }); setMode('view') })
                }}
              >
                {busy && <Loader2 size={14} className="animate-spin" />} Save caps
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {product.conditionCaps.length === 0 ? (
              <span className="text-xs text-gray-400">No price caps — every condition is skipped</span>
            ) : (
              product.conditionCaps.map(c => <CapPill key={c.condition} cap={c} />)
            )}
            <button
              type="button"
              onClick={() => { setCapDrafts(capsToDrafts(product.conditionCaps)); setError(null); setMode('caps') }}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs text-amazon-blue hover:bg-blue-50 dark:hover:bg-blue-900/30"
            >
              <Pencil size={11} /> Edit caps
            </button>
          </div>
        )}
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}

// ─── Main panel ───────────────────────────────────────────────────────────────

export default function GwsBotPanel() {
  const [state, setState] = useState<BotState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [adding, setAdding] = useState(false)
  const [banner, setBanner] = useState<Banner | null>(null)
  const mountedRef = useRef(true)

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      const data = await api<BotState>('/api/gws-bot')
      if (!mountedRef.current) return
      setState(data)
      setLoadError(null)
    } catch (err) {
      if (mountedRef.current) setLoadError(err instanceof Error ? err.message : 'Could not load GWS Bot')
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }, [])

  const refreshLogs = useCallback(async () => {
    setRefreshing(true)
    try {
      const { logs } = await api<{ logs: RunLog[] }>('/api/gws-bot/logs?limit=50')
      if (mountedRef.current) setState(s => (s ? { ...s, logs } : s))
    } catch (err) {
      if (mountedRef.current) setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'Could not refresh logs' })
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void load()
    return () => { mountedRef.current = false }
  }, [load])

  async function toggleGlobal() {
    if (!state || toggling) return
    setToggling(true)
    setBanner(null)
    try {
      const res = await api<{ enabled: boolean; updatedAt: string; updatedBy: string | null }>('/api/gws-bot/config', {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !state.enabled }),
      })
      setState(s => (s ? { ...s, enabled: res.enabled, updatedAt: res.updatedAt, updatedBy: res.updatedBy } : s))
      setBanner({ kind: 'success', message: res.enabled ? 'GWS Bot resumed' : 'GWS Bot paused — Nori will skip every restock' })
    } catch (err) {
      setBanner({ kind: 'error', message: err instanceof Error ? err.message : 'Could not update GWS Bot' })
    } finally {
      setToggling(false)
    }
  }

  const replaceProduct = (p: Product) =>
    setState(s => (s ? { ...s, products: s.products.map(x => (x.id === p.id ? p : x)) } : s))

  async function createProduct(payload: ProductPayload) {
    const { product } = await api<{ product: Product }>('/api/gws-bot/products', { method: 'POST', body: JSON.stringify(payload) })
    setState(s => (s ? { ...s, products: [...s.products, product] } : s))
    setAdding(false)
    setBanner({ kind: 'success', message: `Watching "${product.title}"` })
  }

  async function patchProduct(id: string, patch: Partial<ProductPayload>) {
    const { product } = await api<{ product: Product }>(`/api/gws-bot/products/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
    replaceProduct(product)
  }

  async function deleteProduct(p: Product) {
    if (!window.confirm(`Stop watching "${p.title}"? Its run log entries are kept.`)) return
    await api(`/api/gws-bot/products/${encodeURIComponent(p.id)}`, { method: 'DELETE' })
    setState(s => (s ? { ...s, products: s.products.filter(x => x.id !== p.id) } : s))
  }

  if (!state) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
        {loadError ? (
          <>
            <AlertCircle size={14} className="text-red-500" />
            <span className="text-red-600 dark:text-red-400">{loadError}</span>
            <button type="button" className={BTN_SECONDARY} onClick={() => void load()}>Retry</button>
          </>
        ) : (
          <><Loader2 size={14} className="animate-spin" /> Loading…</>
        )}
      </div>
    )
  }

  const activeCount = state.products.filter(p => p.enabled).length

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header */}
      <div className={clsx(CARD, 'p-4 flex flex-wrap items-center justify-between gap-4')}>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold text-gray-900 dark:text-gray-100">GWS Bot</h1>
            <span
              className={clsx(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium',
                state.enabled
                  ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                  : 'bg-gray-200 text-gray-700 dark:bg-gray-700 dark:text-gray-200',
              )}
            >
              <span className={clsx('h-1.5 w-1.5 rounded-full', state.enabled ? 'bg-green-500 animate-pulse' : 'bg-gray-500')} />
              {state.enabled ? 'Active' : 'Paused'}
            </span>
          </div>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            When a GoWholesale restock alert arrives, Nori auto-adds to cart / reserves watched products only if the
            item&apos;s condition has a price cap and the unit price is at or below it. Matching: exact GWS SKU → base
            product ID → title.
          </p>
          {state.updatedAt && (
            <p className="mt-1 text-xs text-gray-400">
              Last switched {new Date(state.updatedAt).toLocaleString()}{state.updatedBy ? ` by ${state.updatedBy}` : ''}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void toggleGlobal()}
          disabled={toggling}
          aria-pressed={state.enabled}
          className={clsx(
            'inline-flex items-center gap-2 h-11 px-5 rounded-lg text-white text-sm font-semibold shadow-sm disabled:opacity-50',
            state.enabled ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700',
          )}
        >
          {toggling ? <Loader2 size={16} className="animate-spin" /> : state.enabled ? <Pause size={16} /> : <Play size={16} />}
          {state.enabled ? 'Pause GWS Bot' : 'Resume GWS Bot'}
        </button>
      </div>

      {banner && (
        <div
          role={banner.kind === 'error' ? 'alert' : 'status'}
          className={clsx(
            'flex items-start gap-2 rounded-md border px-3 py-2 text-sm',
            banner.kind === 'success'
              ? 'border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-900/30 dark:text-green-300'
              : 'border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/30 dark:text-red-300',
          )}
        >
          {banner.kind === 'success' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <AlertCircle size={16} className="mt-0.5 shrink-0" />}
          <span className="flex-1">{banner.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setBanner(null)} className="opacity-60 hover:opacity-100"><X size={14} /></button>
        </div>
      )}

      {/* Watched products */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200">
            Watched Products <span className="font-normal text-gray-400">({activeCount}/{state.products.length} enabled)</span>
          </h2>
          {!adding && (
            <button type="button" className={BTN_PRIMARY} onClick={() => setAdding(true)}>
              <Plus size={14} /> Add Product
            </button>
          )}
        </div>

        {adding && <ProductForm submitLabel="Add product" onSubmit={createProduct} onCancel={() => setAdding(false)} />}

        {state.products.length === 0 && !adding ? (
          <div className={clsx(CARD, 'p-6 text-center text-sm text-gray-500 dark:text-gray-400')}>
            No watched products yet. Add one with its GoWholesale URL and per-condition price caps.
          </div>
        ) : (
          <div className="space-y-3">
            {state.products.map(p => (
              <ProductCard key={p.id} product={p} onPatch={patchProduct} onDelete={deleteProduct} />
            ))}
          </div>
        )}
      </section>

      {/* Run log */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-gray-700 dark:text-gray-200">Recent Activity</h2>
          <button type="button" className={BTN_SECONDARY} onClick={() => void refreshLogs()} disabled={refreshing}>
            <RefreshCw size={14} className={clsx(refreshing && 'animate-spin')} /> Refresh
          </button>
        </div>
        {state.logs.length === 0 ? (
          <div className={clsx(CARD, 'p-6 text-center text-sm text-gray-500 dark:text-gray-400')}>
            No activity yet. Nori logs every GoWholesale restock check here.
          </div>
        ) : (
          <div className={clsx(CARD, 'overflow-x-auto')}>
            <table className="min-w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-800 text-left text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">
                <tr>
                  <th className="px-3 py-2">Timestamp</th>
                  <th className="px-3 py-2">Product</th>
                  <th className="px-3 py-2">Condition</th>
                  <th className="px-3 py-2 text-right">Unit Price</th>
                  <th className="px-3 py-2 text-right">Qty</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                {state.logs.map(l => {
                  const st = STATUS_STYLES[l.status as GwsRunLogStatus] ?? {
                    label: l.status,
                    className: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
                  }
                  return (
                    <tr key={l.id} className="align-top text-gray-800 dark:text-gray-200">
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-gray-500 dark:text-gray-400">
                        {new Date(l.createdAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2">
                        <div data-no-translate className="font-medium">
                          {l.url ? (
                            <a href={l.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{l.productTitle}</a>
                          ) : l.productTitle}
                        </div>
                        {l.sku && <div data-no-translate className="font-mono text-[11px] text-gray-500 dark:text-gray-400">{l.sku}</div>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{l.condition ?? '—'}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{fmtMoney(l.unitPrice)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.qty ?? '—'}</td>
                      <td className="px-3 py-2">
                        <span className={clsx('whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', st.className)}>{st.label}</span>
                      </td>
                      <td data-no-translate className="px-3 py-2 text-xs text-gray-600 dark:text-gray-300 whitespace-pre-wrap break-words max-w-xs">
                        {l.note ?? ''}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
