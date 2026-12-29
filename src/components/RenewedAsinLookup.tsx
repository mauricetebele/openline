'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle, Check, Copy, ExternalLink, Loader2, Search, X,
} from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'

const BATCH_CAP = 25

interface ProductHit {
  id: string
  sku: string
  description: string
}

interface AsinMatchPick {
  asin: string
  title: string
  confidence: number
  reasoning: string
  mismatches: string[]
  renewedPremium: boolean
  imageUrl: string | null
}

interface LookupResult {
  productId: string
  sku: string
  description: string
  status: 'matched' | 'no_match' | 'error'
  match: AsinMatchPick | null
  runnerUps: AsinMatchPick[]
  queries: string[]
  candidateCount: number
  error: string | null
  warning: string | null
}

const INPUT =
  'w-full h-9 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm text-gray-900 dark:text-gray-100 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-amazon-blue/40'
const BTN_PRIMARY =
  'inline-flex items-center gap-1.5 h-9 px-4 rounded-md bg-amazon-blue hover:bg-blue-700 text-white text-sm font-medium disabled:opacity-50'
const BTN_SECONDARY =
  'inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50'
const CARD = 'rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900'

function amazonUrl(asin: string) {
  return `https://www.amazon.com/dp/${asin}`
}

function confidenceClass(n: number) {
  if (n >= 80) return 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
  if (n >= 55) return 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
  return 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300'
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value)
  toast.success(`Copied ${value}`)
}

function MatchCard({ pick, highlight }: { pick: AsinMatchPick; highlight?: boolean }) {
  const img = pick.imageUrl || `/api/asin-image?asin=${encodeURIComponent(pick.asin)}`
  return (
    <div className={clsx('flex gap-3', highlight ? '' : 'opacity-95')}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={img}
        alt=""
        className="h-20 w-20 shrink-0 rounded-md border border-gray-200 dark:border-gray-700 object-contain bg-white"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={amazonUrl(pick.asin)}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-sm font-semibold text-amazon-blue hover:underline inline-flex items-center gap-1"
          >
            {pick.asin}
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-medium', confidenceClass(pick.confidence))}>
            {pick.confidence}% confidence
          </span>
          {pick.renewedPremium && (
            <span className="rounded-full bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300 px-2 py-0.5 text-[11px] font-medium">
              Renewed Premium
            </span>
          )}
        </div>
        <p className="mt-1 text-sm text-gray-800 dark:text-gray-100">{pick.title}</p>
        {pick.reasoning && (
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{pick.reasoning}</p>
        )}
        {pick.mismatches.length > 0 && (
          <ul className="mt-2 space-y-1">
            {pick.mismatches.map(m => (
              <li key={m} className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{m}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2">
          <button type="button" className={BTN_SECONDARY} onClick={() => copyText(pick.asin)}>
            <Copy className="h-3.5 w-3.5" />
            Use this ASIN
          </button>
        </div>
      </div>
    </div>
  )
}

export default function RenewedAsinLookup() {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ProductHit[]>([])
  const [searching, setSearching] = useState(false)
  const [selected, setSelected] = useState<ProductHit[]>([])
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [results, setResults] = useState<LookupResult[]>([])
  const [error, setError] = useState<string | null>(null)

  const selectedIds = useMemo(() => new Set(selected.map(p => p.id)), [selected])

  const search = useCallback(async (q: string) => {
    const term = q.trim()
    if (!term) { setHits([]); return }
    setSearching(true)
    try {
      const res = await fetch(`/api/products?search=${encodeURIComponent(term)}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Product search failed')
      const rows = Array.isArray(data?.data) ? data.data : []
      setHits(rows.slice(0, 40).map((p: ProductHit) => ({ id: p.id, sku: p.sku, description: p.description })))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Product search failed')
    } finally {
      setSearching(false)
    }
  }, [])

  useEffect(() => {
    const t = setTimeout(() => { void search(query) }, 250)
    return () => clearTimeout(t)
  }, [query, search])

  function toggle(product: ProductHit) {
    setSelected(prev => {
      if (prev.some(p => p.id === product.id)) return prev.filter(p => p.id !== product.id)
      if (prev.length >= BATCH_CAP) {
        toast.error(`Select at most ${BATCH_CAP} products per run.`)
        return prev
      }
      return [...prev, product]
    })
  }

  async function runLookup() {
    if (selected.length === 0) {
      toast.error('Select at least one product.')
      return
    }
    setRunning(true)
    setError(null)
    setResults([])
    setProgress({ done: 0, total: selected.length })
    const collected: LookupResult[] = []
    try {
      for (let i = 0; i < selected.length; i++) {
        const product = selected[i]
        const res = await fetch('/api/renewed-asin-lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ productId: product.id }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          const message = data?.error || `Lookup failed (${res.status})`
          collected.push({
            productId: product.id,
            sku: product.sku,
            description: product.description,
            status: 'error',
            match: null,
            runnerUps: [],
            queries: [],
            candidateCount: 0,
            error: message,
            warning: null,
          })
          setResults([...collected])
          if (res.status === 503 || res.status === 401) {
            setError(message)
            break
          }
        } else {
          const row = Array.isArray(data.results) ? data.results[0] : null
          if (row) collected.push(row)
          setResults([...collected])
        }
        setProgress({ done: i + 1, total: selected.length })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lookup failed')
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className={clsx(CARD, 'p-4')}>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
          Search internal products
        </label>
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <input
            className={clsx(INPUT, 'pl-8')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="SKU or description…"
          />
        </div>
        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
          Select one product or a batch of up to {BATCH_CAP}. Internal products store SKU and description; brand, model, storage, color, and carrier are read from those fields.
        </p>

        {searching && (
          <p className="mt-3 text-sm text-gray-500 inline-flex items-center gap-1.5">
            <Loader2 className="h-4 w-4 animate-spin" /> Searching…
          </p>
        )}

        {hits.length > 0 && (
          <ul className="mt-3 max-h-64 overflow-auto divide-y divide-gray-100 dark:divide-gray-800 rounded-md border border-gray-200 dark:border-gray-700">
            {hits.map(p => {
              const on = selectedIds.has(p.id)
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => toggle(p)}
                    className={clsx(
                      'w-full text-left px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-gray-800',
                      on && 'bg-blue-50 dark:bg-blue-950/40',
                    )}
                  >
                    <span className="font-mono text-xs text-gray-500">{p.sku}</span>
                    <span className="block text-gray-900 dark:text-gray-100">{p.description}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        {selected.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {selected.map(p => (
              <span
                key={p.id}
                className="inline-flex items-center gap-1 rounded-full bg-gray-100 dark:bg-gray-800 px-2.5 py-1 text-xs text-gray-700 dark:text-gray-200"
              >
                {p.sku}
                <button type="button" onClick={() => toggle(p)} aria-label={`Remove ${p.sku}`}>
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className={BTN_PRIMARY} disabled={running || selected.length === 0} onClick={() => void runLookup()}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            Find Renewed ASIN
          </button>
          {progress && (
            <span className="text-xs text-gray-500">
              {progress.done} / {progress.total} products
            </span>
          )}
          <span className="text-xs text-gray-500">
            Products have no ASIN field, so matches are copied rather than saved.
          </span>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40 px-3 py-2 text-sm text-red-700 dark:text-red-300 flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </div>
      )}

      {results.map(row => (
        <div key={row.productId} className={clsx(CARD, 'p-4')}>
          <div className="mb-3">
            <p className="font-mono text-xs text-gray-500">{row.sku}</p>
            <p className="text-sm font-medium text-gray-900 dark:text-gray-100">{row.description}</p>
          </div>

          {row.status === 'error' && (
            <p className="text-sm text-red-600 dark:text-red-400 flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              {row.error}
            </p>
          )}

          {row.status === 'no_match' && (
            <p className="text-sm text-gray-600 dark:text-gray-300">
              No Renewed ASIN match found{row.candidateCount ? ` after reviewing ${row.candidateCount} catalog hits` : ''}.
              {row.error ? ` ${row.error}` : ''}
            </p>
          )}

          {row.warning && (
            <p className="mb-3 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {row.warning}
            </p>
          )}

          {row.match && <MatchCard pick={row.match} highlight />}

          {row.runnerUps.length > 0 && (
            <div className="mt-4 border-t border-gray-100 dark:border-gray-800 pt-3 space-y-3">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Runner-up candidates</p>
              {row.runnerUps.map(r => <MatchCard key={r.asin} pick={r} />)}
            </div>
          )}

          {row.status === 'matched' && row.match && (
            <p className="mt-3 text-[11px] text-gray-400 inline-flex items-center gap-1">
              <Check className="h-3 w-3" /> Use this ASIN copies it to the clipboard. Products have no ASIN field to save into yet.
            </p>
          )}
        </div>
      ))}
    </div>
  )
}
